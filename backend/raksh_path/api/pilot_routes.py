"""Read-only NH107 map preview. Set RAKSHAPATH_PILOT_DIR to a trusted snapshot folder."""
import hashlib
import json
import os
import re
from datetime import datetime, timezone, timedelta
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query

from raksh_path.core.feature_engineering import number
from raksh_path.core.pilot_region import _point_to_segment_m, NH107_CORRIDOR_BUFFER_M, PILOT_REGION_ID
from raksh_path.core.pilot_status import Decision, assess
from raksh_path.core.security import require_roles, append_chained_audit, normalize_role
from raksh_path.db.database import (
    record_road_status_event,
    get_unresolved_road_status_events,
    get_road_status_history,
    get_field_report_by_id,
    get_all_users,
)

pilot_router = APIRouter(prefix="/corridor", tags=["NH107 review"])
ERRORS = (OSError, ValueError, TypeError, KeyError, AttributeError, IndexError, OverflowError)
VALID_ROAD_STATUSES = ("OPEN", "CAUTION", "CLOSED", "UNKNOWN")
AUTHORIZED_ROAD_STATUS_ROLES = ("field_crew", "dispatcher", "commander", "district_officer", "admin", "gov_admin")
AUTHORIZED_REPORT_VERIFIER_ROLES = {"dispatcher", "commander", "district_officer", "admin", "gov_admin"}
LINKED_REPORT_VALID_STATUSES = {"verified", "action_in_progress", "resolved"}
JUNCTION_AMBIGUITY_M = 15.0
_FORBIDDEN_ML_SOURCES = {"ml", "ml_model", "ai", "model", "auto", "automated", "prediction", "predicted", "forecast", "corridor_model"}


def get_max_validity_timedelta() -> timedelta:
    raw = os.environ.get("ROAD_STATUS_MAX_VALIDITY_MINUTES", "120")
    try:
        mins = int(raw)
    except ValueError:
        mins = 120
    # Hard cap: never exceed 2 hours (120 minutes); must be positive
    mins = max(1, min(120, mins))
    return timedelta(minutes=mins)


def compute_features_sha256(features: List[Dict[str, Any]]) -> str:
    canonical = json.dumps(features, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(canonical).hexdigest()


def _require(ok):
    if not ok:
        raise ValueError("Invalid snapshot")


def _read(path):
    _require(path.stat().st_size <= 8_000_000)
    return json.loads(path.read_text(encoding="utf-8"))


def _date(value):
    t = datetime.fromisoformat(value.replace("Z", "+00:00"))
    _require(t.utcoffset() is not None)
    return t.astimezone(timezone.utc)


def _geometry(doc):
    _require(doc["review_only"] is True and doc["type"] == "FeatureCollection")
    _date(doc["osm_base_time"])
    _require(0 < len(doc["features"]) <= 200)
    items = {}
    for f in doc["features"]:
        p = f["properties"]
        sid = p["segment_id"]
        _require(sid == f["id"] and sid not in items and re.fullmatch("NH107-[0-9a-f]{20}", sid))
        _require(p["preview_only"] is True and p["dispatch_allowed"] is False and p["status"] == "UNKNOWN")
        _require(p["leg"] in ("Guptkashi-Sonprayag", "Sonprayag-Gaurikund"))
        coords = f["geometry"]["coordinates"]
        _require(f["geometry"]["type"] == "LineString" and len(coords) >= 2)
        for lon, lat in coords:
            number(lon, 78.9, 79.2)
            number(lat, 30.4, 30.75)
        props = dict(segment_id=sid, leg=p["leg"], length_m=number(p["length_m"], 0.01, 1000),
                     bridge_tag=p["bridge_tag"] if p.get("bridge_tag") in ("yes","no") else None,
                     status="UNKNOWN", reason="No linked authorised road verification",
                     verified_at=None, expires_at=None, verified_source=None,
                     preview_only=True, dispatch_allowed=False,
                     weather={"status":"unavailable"}, terrain={"status":"unavailable"})
        items[sid] = dict(type="Feature", id=sid, properties=props,
                          geometry=dict(type="LineString", coordinates=coords))
    return items


def _sample(src, fields):
    try:
        _require(src["status"] == "available")
        return dict(status="available", **{k:number(src[k], *limits) for k, limits in fields.items()})
    except ERRORS:
        return dict(status="unavailable")


def _context(folder, items, stamp, now):
    files = [p for p in folder.glob("nh107_context_*.json")
             if re.fullmatch(r"nh107_context_[0-9]{8}T[0-9]{12}Z\.json", p.name)]
    if not files:
        return dict(status="missing")
    doc = _read(max(files, key=lambda p:p.name))
    _require(doc["review_only"] is True and doc["osm_base_time"] == stamp)
    rows = {r["segment_id"]:r for r in doc["segments"]}
    _require(len(rows) == len(doc["segments"]) and rows.keys() == items.keys())
    requested, start, end = [_date(doc[k]) for k in ("requested_utc","start_ist","end_ist")]
    _require(requested <= now and requested <= start < requested+timedelta(hours=1)
             and end-start == timedelta(hours=6))
    pending = {}
    for key, row in rows.items():
        _require(row["leg"] == items[key]["properties"]["leg"] and row["status"] == "UNKNOWN"
                 and row["preview_only"] is True and row["dispatch_allowed"] is False)
        x, y = row["midpoint_lon_lat"]
        location = [number(x,78.9,79.2), number(y,30.4,30.75)]
        weather = _sample(row.get("weather"), dict(grid_lat=(-90,90), grid_lon=(-180,180),
            grid_km=(0,40), precipitation_mm=(0,), snowfall_cm=(0,),
            peak_sampled_wind_kmh=(0,), peak_gust_kmh=(0,)))
        terrain = _sample(row.get("terrain"), dict(elevation_m=(-500,9000),
                          slope_deg=(0,90), local_relief_m=(0,9500)))
        pending[key] = dict(midpoint_lon_lat=location, terrain=terrain,
                            weather=weather if now < end else dict(status="expired"))
    for key, data in pending.items():
        items[key]["properties"].update(data)
    state = "expired" if now >= end else ("upcoming" if now < start else "in_window")
    return dict(status="loaded", forecast_window=state, requested_utc=doc["requested_utc"],
                start_ist=doc["start_ist"], end_ist=doc["end_ist"],
                source="Open-Meteo and Copernicus GLO-90")


def _is_verifier_still_authorized_map(allowed_roles=None) -> Dict[str, bool]:
    """Snapshot live DB user status/role/region for strict read-time authority recheck."""
    auth_map: Dict[str, bool] = {}
    auth_roles = set(allowed_roles or AUTHORIZED_ROAD_STATUS_ROLES)
    try:
        users = get_all_users()
    except Exception:
        return auth_map
    for u in users:
        uid = u.get("user_id")
        if not uid:
            continue
        if u.get("status") != "active":
            auth_map[uid] = False
            continue
        roles = {normalize_role(r) for r in (u.get("roles") or [])}
        if not (roles & auth_roles):
            auth_map[uid] = False
            continue
        if roles & {"admin", "gov_admin"}:
            auth_map[uid] = True
            continue
        auth_map[uid] = u.get("jurisdiction_id") == PILOT_REGION_ID
    return auth_map


def _distance_to_feature_m(lat: float, lon: float, feat: Dict[str, Any]) -> float:
    coords = (feat.get("geometry") or {}).get("coordinates") or []
    best = float("inf")
    for i in range(len(coords) - 1):
        lon1, lat1 = float(coords[i][0]), float(coords[i][1])
        lon2, lat2 = float(coords[i + 1][0]), float(coords[i + 1][1])
        d = _point_to_segment_m(lat, lon, lon1, lat1, lon2, lat2)
        if d < best:
            best = d
    return best


def _validate_linked_report(
    report_id: str,
    target_segment_id: str,
    items: Dict[str, Dict[str, Any]],
    report_verifier_auth_map: Dict[str, bool],
) -> Optional[str]:
    """
    Validates a linked field_report for an NH107 segment.
    Returns None if valid, otherwise a machine-readable failure reason.
    """
    rep = get_field_report_by_id(report_id)
    if not rep:
        return "linked_report_missing"

    verif_status = str(rep.get("verification_status") or "").strip().lower()
    if verif_status in ("rejected", "duplicate"):
        return "linked_report_rejected"
    if verif_status not in LINKED_REPORT_VALID_STATUSES:
        return "linked_report_unverified"

    verifier_id = str(rep.get("verified_by") or "").strip()
    if not verifier_id or report_verifier_auth_map.get(verifier_id) is not True:
        return "linked_report_verifier_unauthorized"

    if rep.get("region_id") != PILOT_REGION_ID:
        return "linked_report_wrong_region"

    lat, lon = rep.get("lat"), rep.get("lon")
    if lat is None or lon is None:
        return "linked_report_missing_gps"

    f_lat, f_lon = float(lat), float(lon)
    dists = {sid: _distance_to_feature_m(f_lat, f_lon, feat) for sid, feat in items.items()}
    target_dist = dists.get(target_segment_id, float("inf"))
    if target_dist > NH107_CORRIDOR_BUFFER_M:
        return "linked_report_outside_segment"

    nearest_sid, nearest_dist = min(dists.items(), key=lambda kv: kv[1])
    # Reject ambiguous junctions first (floating-point ties at shared endpoints are <= 15m apart)
    for sid, d in dists.items():
        if sid != target_segment_id and abs(d - target_dist) <= JUNCTION_AMBIGUITY_M and target_dist - nearest_dist <= JUNCTION_AMBIGUITY_M:
            return "linked_report_ambiguous_junction"
    if nearest_sid != target_segment_id:
        return "linked_report_wrong_segment"
    return None


def _apply_assessed_statuses(items: Dict[str, Dict[str, Any]], dataset_sha256: str, now: datetime) -> None:
    """
    Re-evaluates expiry, verifier authority, conflict detection, dataset hash, and linked report validity
    on EVERY read using pilot_status.assess(). Never falls back to an older record.
    """
    try:
        unresolved = get_unresolved_road_status_events()
    except Exception:
        unresolved = []

    by_seg: Dict[str, List[Dict[str, Any]]] = {}
    for row in unresolved:
        sid = row.get("segment_id")
        if sid in items:
            by_seg.setdefault(sid, []).append(row)

    max_age = get_max_validity_timedelta()
    auth_map = _is_verifier_still_authorized_map(AUTHORIZED_ROAD_STATUS_ROLES)
    report_verifier_auth_map = _is_verifier_still_authorized_map(AUTHORIZED_REPORT_VERIFIER_ROLES)

    for sid, feat in items.items():
        props = feat["properties"]
        rows = by_seg.get(sid) or []
        if not rows:
            props["dataset_sha256"] = dataset_sha256
            props["decision_reason"] = "no_decision"
            continue

        # Any unresolved row created against a different dataset hash forces UNKNOWN (no fallback)
        if any(r.get("dataset_sha256") != dataset_sha256 for r in rows):
            props.update(
                status="UNKNOWN",
                reason="Dataset hash mismatch — re-verification required",
                decision_reason="dataset_hash_mismatch",
                dataset_sha256=dataset_sha256,
                preview_only=True,
                dispatch_allowed=False,
            )
            continue

        # Any unresolved row whose linked report is no longer valid forces UNKNOWN (no fallback)
        invalid_report_reason = None
        for r in rows:
            rep_id = r.get("report_id")
            if rep_id:
                invalid_report_reason = _validate_linked_report(rep_id, sid, items, report_verifier_auth_map)
                if invalid_report_reason:
                    break
        if invalid_report_reason:
            props.update(
                status="UNKNOWN",
                reason=f"Linked report invalid ({invalid_report_reason}) — re-verification required",
                decision_reason=invalid_report_reason,
                dataset_sha256=dataset_sha256,
                preview_only=True,
                dispatch_allowed=False,
            )
            continue

        decisions: List[Decision] = []
        parse_error = False
        for r in rows:
            try:
                decisions.append(
                    Decision(
                        event_id=str(r["event_id"]),
                        segment_id=str(r["segment_id"]),
                        status=str(r["status"]),
                        verified_at=_date(str(r["verified_at"])),
                        expires_at=_date(str(r["expires_at"])),
                        source=str(r["evidence_source"]),
                        operator=str(r["verifier_id"]),
                    )
                )
            except ERRORS:
                parse_error = True
                break

        if parse_error:
            props.update(
                status="UNKNOWN",
                reason="Invalid status record timestamp or format",
                decision_reason="invalid_record",
                dataset_sha256=dataset_sha256,
                preview_only=True,
                dispatch_allowed=False,
            )
            continue

        assessed = assess(
            segment_id=sid,
            decisions=decisions,
            now=now,
            max_age=max_age,
            authorized=lambda d: auth_map.get(d.operator, False) is True,
        )
        props.update(
            status=assessed["status"],
            reason=assessed["reason"],
            decision_reason=assessed["reason"],
            verified_source=assessed["source"],
            verified_at=assessed["verified_at"],
            expires_at=assessed["expires_at"],
            dataset_sha256=dataset_sha256,
            preview_only=True,
            dispatch_allowed=False,
        )


def _load():
    root = os.environ.get("RAKSHAPATH_PILOT_DIR")
    if not root:
        default_dir = Path(__file__).resolve().parents[2] / "data" / "pilot"
        if (default_dir / "nh107_review.geojson").exists():
            root = str(default_dir)
    try:
        _require(root and Path(root).is_absolute())
        folder = Path(root)
        layer = _read(folder / "nh107_review.geojson")
        dataset_sha256 = compute_features_sha256(layer["features"])
        items = _geometry(layer)
    except ERRORS:
        raise HTTPException(503, "Pilot geometry missing or invalid") from None
    now = datetime.now(timezone.utc)
    try:
        context = _context(folder, items, layer["osm_base_time"], now)
    except ERRORS:
        context = dict(status="invalid")
    _apply_assessed_statuses(items, dataset_sha256, now)
    meta = dict(corridor="NH107", segment_count=len(items), preview_only=True,
                dispatch_allowed=False, osm_base_time=layer["osm_base_time"],
                dataset_sha256=dataset_sha256,
                attribution="© OpenStreetMap contributors https://www.openstreetmap.org/copyright",
                context=context, note="Map review only. Weather and terrain do not confirm access.")
    return meta, items


@pilot_router.get("")
def summary():
    meta, items = _load()
    props = [f["properties"] for f in items.values()]
    status_counts = {s: sum(p["status"] == s for p in props) for s in VALID_ROAD_STATUSES}
    return dict(**meta, unknown_count=status_counts["UNKNOWN"],
                status_counts=status_counts,
                weather_available=sum(p["weather"]["status"] == "available" for p in props),
                terrain_available=sum(p["terrain"]["status"] == "available" for p in props))


@pilot_router.get("/segments")
def segments():
    meta, items = _load()
    return dict(**meta, type="FeatureCollection", features=list(items.values()))


@pilot_router.get("/segments/{segment_id}")
def segment(segment_id: str):
    meta, items = _load()
    if segment_id not in items:
        raise HTTPException(404, "Unknown pilot segment")
    return dict(**meta, **items[segment_id])


@pilot_router.post("/segments/{segment_id}/status")
def set_segment_status(
    segment_id: str,
    payload: Dict[str, Any],
    user: Dict[str, Any] = Depends(require_roles(*AUTHORIZED_ROAD_STATUS_ROLES)),
):
    role = user.get("role")
    if role not in ("admin", "gov_admin"):
        jur = user.get("jurisdiction_id")
        if not jur or jur != "rudraprayag":
            raise HTTPException(403, "Only rudraprayag-scoped authorised staff or global admins may update NH107 road status.")

    meta, items = _load()
    if segment_id not in items:
        raise HTTPException(404, f"Unknown NH107 pilot segment_id '{segment_id}'.")

    raw_status = str(payload.get("status") or "").strip().upper()
    if raw_status not in VALID_ROAD_STATUSES:
        raise HTTPException(422, f"Invalid status '{raw_status}'. Must be one of {VALID_ROAD_STATUSES}.")

    raw_source = str(payload.get("evidence_source") or payload.get("source") or "").strip()
    if not raw_source:
        raise HTTPException(422, "evidence_source (or source) is required.")
    src_norm = raw_source.lower().replace("-", "_").replace(" ", "_")
    if src_norm in _FORBIDDEN_ML_SOURCES or any(tok in src_norm.split("_") for tok in ("ml", "ai", "model", "auto", "automated", "predicted")):
        raise HTTPException(422, "ML/automated sources cannot set NH107 road status; authorised human verification is required.")

    client_hash = str(payload.get("dataset_sha256") or "").strip()
    if not client_hash:
        raise HTTPException(422, "dataset_sha256 is required for road status writes.")
    if client_hash != meta["dataset_sha256"]:
        raise HTTPException(422, "Submitted dataset_sha256 does not match the active NH107 pilot dataset.")

    now = datetime.now(timezone.utc)
    max_age = get_max_validity_timedelta()
    if payload.get("expires_at"):
        try:
            exp_dt = _date(str(payload["expires_at"]))
        except ERRORS:
            raise HTTPException(422, "expires_at must be a valid ISO-8601 timestamp with timezone.")
        if exp_dt <= now:
            raise HTTPException(422, "expires_at must be in the future.")
        if exp_dt - now > max_age:
            raise HTTPException(422, f"expires_at exceeds maximum validity of {int(max_age.total_seconds() // 60)} minutes.")
    else:
        exp_dt = now + max_age

    report_id = payload.get("report_id")
    if report_id is not None:
        report_id = str(report_id).strip() or None
        if report_id:
            report_verifier_auth_map = _is_verifier_still_authorized_map(AUTHORIZED_REPORT_VERIFIER_ROLES)
            err_reason = _validate_linked_report(report_id, segment_id, items, report_verifier_auth_map)
            if err_reason:
                raise HTTPException(422, f"Invalid linked report_id '{report_id}': {err_reason}.")

    saved = record_road_status_event({
        "segment_id": segment_id,
        "status": raw_status,
        "evidence_source": raw_source,
        "note": str(payload.get("note")).strip() if payload.get("note") is not None else None,
        "verifier_id": user["sub"],
        "verifier_role": role,
        "verified_at": now.isoformat(),
        "expires_at": exp_dt.isoformat(),
        "dataset_sha256": meta["dataset_sha256"],
        "report_id": report_id,
    })
    append_chained_audit(
        actor_id=user["sub"],
        actor_role=role,
        action="road_segment.status_updated",
        target_type="nh107_segment",
        target_id=segment_id,
        before_summary=None,
        after_summary=raw_status,
        details={
            "event_id": saved["event_id"],
            "evidence_source": raw_source,
            "expires_at": saved["expires_at"],
            "dataset_sha256": meta["dataset_sha256"],
            "report_id": report_id,
        },
    )
    return {
        "success": True,
        "preview_only": True,
        "dispatch_allowed": False,
        "decision": saved,
    }


@pilot_router.get("/segments/{segment_id}/status/history")
def segment_status_history(
    segment_id: str,
    limit: int = Query(50, ge=1, le=200),
    user: Dict[str, Any] = Depends(require_roles(*AUTHORIZED_ROAD_STATUS_ROLES)),
):
    role = user.get("role")
    if role not in ("admin", "gov_admin") and user.get("jurisdiction_id") != "rudraprayag":
        raise HTTPException(403, "Not authorized to view NH107 road status history.")
    _, items = _load()
    if segment_id not in items:
        raise HTTPException(404, f"Unknown NH107 pilot segment_id '{segment_id}'.")
    return {"success": True, "segment_id": segment_id, "history": get_road_status_history(segment_id, limit=limit)}

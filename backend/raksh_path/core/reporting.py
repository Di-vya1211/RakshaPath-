"""
Advanced Field Crew Feedback & Reporting Service (Module 5).
Supports offline-first idempotent submissions, photo & voice note attachments,
strict verification workflow (pending -> verified/rejected/duplicate),
and ground-truth feedback into hazard map & ML training dataset ONLY after verification.
"""
import uuid
import logging
from datetime import datetime, timezone
from typing import Dict, Any, List, Optional, Tuple

from raksh_path.core.routing import router
from raksh_path.core.flood_model import flood_model
from raksh_path.core.road_graph import haversine_distance_m
from raksh_path.db.database import (
    save_field_report,
    delete_field_report,
    get_field_reports,
    get_field_report_by_id,
    update_field_report_verification,
    save_ml_feedback_sample,
    get_ml_feedback_samples,
    save_incident,
    add_activity_event,
    write_audit_log,
)
from raksh_path.realtime.ws_manager import ws_manager

logger = logging.getLogger("raksh_path.reporting")

VALID_VERIFICATION_STATUSES = (
    "pending",
    "under_verification",
    "community_confirmed",
    "verified",
    "action_in_progress",
    "resolved",
    "rejected",
    "duplicate",
)
VALID_ACCESSIBILITY = ("passable", "high_clearance_only", "impassable")


def evaluate_report_checks(
    region_id: str,
    reporter_id: str,
    hazard_type: str,
    lat: Optional[float],
    lon: Optional[float],
    created_ts: str,
    *,
    data_origin: str = "live",
    report_type: str = "",
    client_report_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Advisory only. Nearby accounts cannot replace field verification."""
    from raksh_path.core.report_review import review
    from raksh_path.regions import region_manager

    center = None
    try:
        center = region_manager.get_region(region_id).get("center")
    except Exception:
        logger.debug("Region center unavailable for review")
    current = dict(region_id=region_id, reporter_id=reporter_id, hazard_type=hazard_type,
                   lat=lat, lon=lon, created_at=created_ts, data_origin=data_origin,
                   report_type=report_type, client_report_id=client_report_id)
    try:
        recent = get_field_reports(region_id=region_id, limit=50) if region_id else []
    except Exception:
        logger.warning("Report history unavailable for review")
        recent = None
    checks = review(current, recent or [], center=center)
    if recent is None:
        checks["review_flags"].append("history_unavailable")
    elif len(recent) == 50:
        checks["review_flags"].append("limited_history")
    return checks


def _find_nearest_edge(lat: float, lon: float) -> Optional[Tuple[str, str, int, Dict[str, Any]]]:
    G = router.G
    best_edge = None
    best_dist = float("inf")
    for u, v, k, attrs in G.edges(keys=True, data=True):
        geom = attrs.get("geometry")
        if geom:
            for pt in geom:
                d = haversine_distance_m(lat, lon, pt[1], pt[0])
                if d < best_dist:
                    best_dist = d
                    best_edge = (u, v, k, attrs)
    return best_edge


def submit_field_report(
    region_id: Optional[str],
    reporter_id: str,
    reporter_callsign: str,
    reporter_role: str,
    report_type: str,
    hazard_type: str,
    u_node: Optional[str] = None,
    v_node: Optional[str] = None,
    lat: Optional[float] = None,
    lon: Optional[float] = None,
    water_depth_cm: Optional[float] = None,
    vehicle_accessibility: str = "impassable",
    severity: int = 3,
    description: str = "",
    photo_path: Optional[str] = None,
    voice_note_path: Optional[str] = None,
    client_report_id: Optional[str] = None,
    reported_at: Optional[str] = None,
    create_linked_incident: bool = True,
    data_origin: str = "live",
) -> Dict[str, Any]:
    """
    Persists a field crew report in `pending` state and optionally registers
    a linked incident in the Officer Command queue.
    NEVER modifies road passability or ML training datasets until verified.
    """
    if vehicle_accessibility not in VALID_ACCESSIBILITY:
        vehicle_accessibility = "impassable"

    # For authenticated idempotent retries, reuse the saved report's region_id (never default it).
    from raksh_path.db.database import get_db_connection, _ANONYMOUS_REPORTER_IDS
    existing_region: Optional[str] = None
    if client_report_id and reporter_id and str(reporter_id).strip() not in _ANONYMOUS_REPORTER_IDS:
        _conn = get_db_connection()
        try:
            _cur = _conn.cursor()
            _cur.execute(
                "SELECT region_id FROM field_reports WHERE client_report_id = ? AND reporter_id = ?",
                (client_report_id, str(reporter_id).strip()),
            )
            _row = _cur.fetchone()
            if _row:
                existing_region = dict(_row).get("region_id")
        finally:
            _conn.close()

    if existing_region:
        region_id = existing_region
    else:
        # Resolve region strictly from GPS (NH107 geometry first, then unambiguous bbox).
        from raksh_path.core.pilot_region import resolve_report_region
        region_id = resolve_report_region(region_id, lat, lon)

    created_ts = reported_at or datetime.now(timezone.utc).isoformat()
    checks = evaluate_report_checks(
        region_id=region_id,
        reporter_id=reporter_id,
        hazard_type=hazard_type,
        lat=lat,
        lon=lon,
        created_ts=created_ts,
        data_origin=data_origin, report_type=report_type, client_report_id=client_report_id,
    )
    report = {
        "id": f"FREP-{uuid.uuid4().hex[:8].upper()}",
        "client_report_id": client_report_id,
        "region_id": region_id,
        "reporter_id": reporter_id,
        "reporter_callsign": reporter_callsign,
        "reporter_role": reporter_role,
        "report_type": report_type,
        "hazard_type": hazard_type,
        "u_node": u_node,
        "v_node": v_node,
        "lat": lat,
        "lon": lon,
        "water_depth_cm": water_depth_cm,
        "vehicle_accessibility": vehicle_accessibility,
        "severity": max(1, min(5, int(severity))),
        "description": description,
        "photo_path": photo_path,
        "voice_note_path": voice_note_path,
        "verification_status": "pending",
        "data_origin": data_origin,
        "created_at": created_ts,
    }

    saved = save_field_report(report)
    saved["verification_checks"] = checks
    is_new_report = saved.get("id") == report["id"]
    needs_workflow_init = is_new_report or not saved.get("assigned_to_user_id")

    # Initialize interconnected 13-role workflow atomically with report creation.
    # On failure for a new report, roll back the inserted row so no orphan remains.
    # On replay of an existing unassigned row, repair workflow assignment without duplicating.
    if needs_workflow_init:
        from raksh_path.core.workflow_engine import initialize_report_workflow
        try:
            wf_meta = initialize_report_workflow(
                saved,
                track=report_type if report_type in ("fleet", "bus") else "standard",
            )
            saved.update(wf_meta)
        except Exception:
            if is_new_report:
                delete_field_report(saved["id"])
            raise

    linked_incident = None
    if create_linked_incident and lat is not None and lon is not None:
        inc_id = f"INC-REP-{saved['id'].split('-')[-1]}"
        linked_incident = {
            "id": inc_id,
            "region_id": region_id,
            "lat": float(lat),
            "lon": float(lon),
            "incident_type": "water_rescue" if hazard_type in ("flooded_road", "deep_water") else "structural_collapse",
            "disaster_type": "flood" if hazard_type in ("flooded_road", "deep_water") else (
                "landslide" if hazard_type == "landslide" else "flood"
            ),
            "severity": max(1, min(5, int(severity))),
            "required_specialty": "trauma",
            "description": f"[{reporter_callsign} Report {saved['id']}] {hazard_type.replace('_', ' ').title()}: {description or 'Field hazard reported'}",
            "status": "pending",
            "data_origin": data_origin,
        }
        save_incident(linked_incident)
        saved["linked_incident_id"] = inc_id

    add_activity_event(
        event_type="report.submitted",
        actor_id=reporter_id,
        actor_role=reporter_role,
        summary=f"Field report {saved['id']} ({hazard_type}) submitted by {reporter_callsign} [Pending Verification]",
        region_id=region_id,
        incident_id=linked_incident["id"] if linked_incident else None,
        payload={"report_id": saved["id"], "hazard_type": hazard_type, "water_depth_cm": water_depth_cm},
        data_origin=data_origin,
    )

    ws_manager.broadcast_sync(
        event_type="report.submitted",
        payload=saved,
        region_id=region_id,
        data_origin=data_origin,
    )
    if linked_incident:
        ws_manager.broadcast_sync(
            event_type="incident.created",
            payload={"incident": linked_incident, "source_report_id": saved["id"]},
            region_id=region_id,
            data_origin=data_origin,
        )
    return saved


VERIFY_ALLOWED_STAGES = {
    "Field verified",
    "Dispatch verified",
    "Approved",
    "Safety cleared",
    "Work completed",
    "Reopen service",
    "Resolved",
}


def verify_field_report(
    report_id: str,
    new_status: str,
    verifier_id: str,
    verifier_role: str,
    notes: Optional[str] = None,
    verified_water_depth_cm: Optional[float] = None,
    verifier_region_id: Optional[str] = None,
    enforce_workflow_stage: bool = True,
) -> Dict[str, Any]:
    """
    Transitions a field report to verified / rejected / duplicate.
    Only when verified does it update the hazard graph, record ML ground-truth feedback,
    and alert affected active vehicles.
    Enforces that direct verification cannot bypass Field Crew workflow stages.
    """
    if new_status not in ("verified", "rejected", "duplicate"):
        raise ValueError("Status must be 'verified', 'rejected', or 'duplicate'")

    existing = get_field_report_by_id(report_id)
    if not existing:
        raise ValueError(f"Field report '{report_id}' not found")

    if verifier_role not in ("admin", "gov_admin"):
        if not verifier_region_id:
            raise PermissionError(
                f"Region assignment required: verifier role '{verifier_role}' with no jurisdiction_id cannot verify reports."
            )
        if existing.get("region_id") and verifier_region_id != existing.get("region_id"):
            raise PermissionError(
                f"Region mismatch: verifier region '{verifier_region_id}' cannot verify report in '{existing.get('region_id')}'."
            )

    if enforce_workflow_stage and new_status == "verified":
        current_stage = existing.get("workflow_stage") or "Reported"
        if current_stage not in VERIFY_ALLOWED_STAGES:
            raise PermissionError(
                f"Cannot directly verify report '{report_id}' while in stage '{current_stage}'. "
                f"Complete Field Crew assessment first (expected stage in {sorted(VERIFY_ALLOWED_STAGES)})."
            )

    updated = update_field_report_verification(
        report_id=report_id,
        verification_status=new_status,
        verified_by=verifier_id,
        notes=notes,
    )

    write_audit_log(
        actor_id=verifier_id,
        actor_role=verifier_role,
        action=f"field_report.{new_status}",
        target_type="field_report",
        target_id=report_id,
        details={"notes": notes, "hazard_type": existing.get("hazard_type")},
    )

    graph_updated = False
    ml_sample_recorded = False

    if new_status == "verified":
        from raksh_path.config import DATA_DIR
        region_id = existing.get("region_id", "prayagraj")
        has_real_graph = (DATA_DIR / f"{region_id}_road_graph.json").exists()
        if has_real_graph and router.region_id != region_id:
            router.switch_region(region_id)

        G = router.G if has_real_graph else None
        u_node = existing.get("u_node")
        v_node = existing.get("v_node")
        target_edge_attrs = None
        target_edge_id = None

        if G is not None and u_node and v_node and G.has_edge(u_node, v_node):
            target_edge_attrs = G[u_node][v_node][0]
            if existing.get("vehicle_accessibility") == "impassable":
                G[u_node][v_node][0]["is_blocked_by_report"] = True
            if G.has_edge(v_node, u_node):
                if existing.get("vehicle_accessibility") == "impassable":
                    G[v_node][u_node][0]["is_blocked_by_report"] = True
            graph_updated = True
        elif G is not None and existing.get("lat") is not None and existing.get("lon") is not None:
            nearest = _find_nearest_edge(float(existing["lat"]), float(existing["lon"]))
            if nearest:
                nu, nv, nk, nattrs = nearest
                target_edge_attrs = nattrs
                if existing.get("vehicle_accessibility") == "impassable":
                    G[nu][nv][nk]["is_blocked_by_report"] = True
                    if G.has_edge(nv, nu):
                        G[nv][nu][0]["is_blocked_by_report"] = True
                if existing.get("water_depth_cm") is not None:
                    G[nu][nv][nk]["observed_water_depth_m"] = float(existing["water_depth_cm"]) / 100.0
                graph_updated = True

        # Record verified observation for ML model evaluation & training dataset
        if target_edge_attrs is not None or existing.get("water_depth_cm") is not None:
            target_edge_id = (target_edge_attrs or {}).get("edge_id")
            predicted_depth_m = None
            if target_edge_attrs is not None:
                predicted_depth_m, _ = flood_model.predict_edge_flood(
                    edge_attrs=target_edge_attrs,
                    rainfall_1h_mm=30.0,
                    rainfall_3h_accum_mm=70.0,
                    river_surge_m=1.2,
                )
            authorized_verifiers = {"dispatcher", "commander", "admin", "district_officer", "gov_admin"}
            authorized_reporters = {"field_crew", "dispatcher", "commander", "admin", "district_officer", "gov_admin"}
            is_authorized_verifier = new_status == "verified" and str(verifier_role or "").lower() in authorized_verifiers
            reporter_is_authorized = str(existing.get("reporter_role") or "").lower() in authorized_reporters

            if verified_water_depth_cm is not None and is_authorized_verifier:
                observed_m = round(float(verified_water_depth_cm) / 100.0, 3)
                measurement_verified = True
            elif reporter_is_authorized and existing.get("water_depth_cm") is not None:
                observed_m = round(float(existing["water_depth_cm"]) / 100.0, 3)
                measurement_verified = is_authorized_verifier
            else:
                observed_m = None
                measurement_verified = False

            save_ml_feedback_sample({
                "report_id": report_id,
                "region_id": region_id,
                "edge_id": target_edge_id,
                "predicted_depth_m": predicted_depth_m,
                "observed_depth_m": observed_m,
                "vehicle_accessibility": existing.get("vehicle_accessibility"),
                "label_verified": measurement_verified,
                "verified_by": verifier_id,
                "verified_at": (updated or {}).get("verified_at") or datetime.now(timezone.utc).isoformat(),
                "data_origin": existing.get("data_origin") or "unknown",
                "is_test": _looks_like_test_marker(report_id)
                or _looks_like_test_marker(existing.get("reporter_id"))
                or _looks_like_test_marker(existing.get("description"))
                or _looks_like_test_marker(verifier_id),
            })
            ml_sample_recorded = True

        add_activity_event(
            event_type="road.closed" if existing.get("vehicle_accessibility") == "impassable" else "report.verified",
            actor_id=verifier_id,
            actor_role=verifier_role,
            summary=f"Verified report {report_id}: {existing.get('hazard_type')} ({existing.get('vehicle_accessibility')})",
            region_id=region_id,
            payload={"report_id": report_id, "graph_updated": graph_updated},
        )

        ws_manager.broadcast_sync(
            event_type="report.verified",
            payload={"report": updated, "graph_updated": graph_updated},
            region_id=region_id,
        )
        if existing.get("vehicle_accessibility") == "impassable":
            ws_manager.broadcast_sync(
                event_type="road.closed",
                payload={"report_id": report_id, "u_node": u_node, "v_node": v_node, "lat": existing.get("lat"), "lon": existing.get("lon")},
                region_id=region_id,
            )

    return {
        "success": True,
        "report": updated,
        "graph_updated": graph_updated,
        "ml_sample_recorded": ml_sample_recorded,
    }


def list_reports(
    region_id: Optional[str] = None,
    status_filter: Optional[str] = None,
    limit: int = 100,
) -> List[Dict[str, Any]]:
    return get_field_reports(region_id=region_id, status_filter=status_filter, limit=limit)


NON_TRAINING_ORIGINS = {"simulation", "demo", "synthetic", "test"}


def _looks_like_test_marker(value: Optional[str]) -> bool:
    if not value:
        return False
    s = str(value).strip().upper()
    return s.startswith("TEST") or s.startswith("[TEST") or "TEST_" in s


def is_training_eligible_sample(sample: Dict[str, Any], report: Optional[Dict[str, Any]] = None) -> bool:
    """
    Strict gate for ML training & evaluation:
    - Excludes unverified rows (label_verified != 1) or missing observed_depth_m.
    - Excludes TEST, simulated, demo, or synthetic rows even if marked label_verified=1.
    """
    if int(sample.get("label_verified") or 0) != 1:
        return False
    if int(sample.get("is_test") or 0) == 1:
        return False
    if sample.get("observed_depth_m") is None:
        return False
    sample_origin = str(sample.get("data_origin") or "unknown").strip().lower()
    if sample_origin != "live":
        return False
    if _looks_like_test_marker(sample.get("report_id")) or _looks_like_test_marker(sample.get("id")):
        return False
    if _looks_like_test_marker(sample.get("verified_by")):
        return False
    if report:
        origin = str(report.get("data_origin") or "unknown").strip().lower()
        if origin != "live":
            return False
        for fld in ("reporter_id", "verified_by", "reporter_callsign", "description"):
            if _looks_like_test_marker(report.get(fld)):
                return False
    return True


def list_ml_feedback(limit: int = 100, verified_only: bool = False, training_only: bool = False) -> Dict[str, Any]:
    raw_samples = get_ml_feedback_samples(limit=limit)
    eligible: List[Dict[str, Any]] = []
    for s in raw_samples:
        rep = get_field_report_by_id(s["report_id"]) if s.get("report_id") else None
        if is_training_eligible_sample(s, rep):
            eligible.append(s)

    if training_only:
        samples = eligible
    elif verified_only:
        samples = [s for s in raw_samples if int(s.get("label_verified") or 0) == 1 and s.get("observed_depth_m") is not None]
    else:
        samples = raw_samples

    # Evaluation MAE is always computed strictly on training-eligible (real, verified) samples
    paired = [s for s in eligible if s.get("predicted_depth_m") is not None and s.get("observed_depth_m") is not None]
    mae = None
    if paired:
        mae = round(sum(abs(s["predicted_depth_m"] - s["observed_depth_m"]) for s in paired) / len(paired), 3)
    return {
        "samples_count": len(samples),
        "total_samples": len(raw_samples),
        "training_eligible_count": len(eligible),
        "excluded_count": len(raw_samples) - len(eligible),
        "evaluated_pairs": len(paired),
        "observed_vs_predicted_mae_m": mae,
        "samples": samples,
    }

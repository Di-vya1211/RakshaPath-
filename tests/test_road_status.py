"""
Tests for feature/road-status (reusing pilot_status.assess()):
- Exact SHA-256 of nh107_review.geojson features (required on every write)
- Authorised rudraprayag humans only; ML sources rejected
- Max validity 2 hours (shorter allowed, longer rejected, configurable)
- Linked report_id validation: exists, verified by authorised staff, not rejected,
  region=rudraprayag, GPS <= 250 m to target segment, no nearer segment, no ambiguous junction
- Every read rechecks expiry, verifier authority, conflict, dataset hash, and linked report validity
- Never falls back to an older record; dispatch_allowed=False always
- No edge_id column in road status tables
"""
import json
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from fastapi.testclient import TestClient

from raksh_path.api.app import app
from raksh_path.api.pilot_routes import compute_features_sha256
from raksh_path.core.security import create_access_token, hash_password, save_user_record
from raksh_path.db.database import (
    record_road_status_event,
    get_db_connection,
    save_field_report,
    update_field_report_verification,
)

EXPECTED_HASH = "f890cc393d46303f50e0da46b5a6211b44d14bb37c2939a95e0fb594e7f1d35d"
client = TestClient(app, client=("road-status-tests", 50600))


def _segments() -> list:
    doc = json.loads(Path("backend/data/pilot/nh107_review.geojson").read_text(encoding="utf-8"))
    return doc["features"]


def _midpoint(feat: dict) -> tuple[float, float]:
    coords = feat["geometry"]["coordinates"]
    mid = coords[len(coords) // 2]
    return float(mid[1]), float(mid[0])


def _hdr(prefix: str, role: str, jur=None) -> tuple[str, dict]:
    uid = f"{prefix}-{uuid.uuid4().hex[:6]}"
    save_user_record({
        "user_id": uid,
        "display_name": f"TEST {role}",
        "roles": [role],
        "jurisdiction_id": jur,
        "status": "active",
        "is_demo": True,
        "id_verification_status": "verified",
        "password_hash": hash_password("TestPass123!"),
    })
    tok, _ = create_access_token(uid, role, [role], f"TEST {role}", jurisdiction_id=jur, is_demo=True)
    return uid, {"Authorization": f"Bearer {tok}"}


def _save_report(region_id: str, lat: float, lon: float, verif_status: str = "verified", verified_by: str = None) -> str:
    rid = f"FREP-RS-{uuid.uuid4().hex[:6].upper()}"
    save_field_report({
        "id": rid,
        "client_report_id": None,
        "region_id": region_id,
        "reporter_id": "test-rs-cit",
        "reporter_callsign": "TEST",
        "reporter_role": "citizen",
        "report_type": "citizen_observation",
        "hazard_type": "landslide",
        "lat": lat,
        "lon": lon,
        "vehicle_accessibility": "impassable",
        "severity": 4,
        "description": "TEST road status report",
        "verification_status": verif_status,
        "verified_by": verified_by,
        "verified_at": datetime.now(timezone.utc).isoformat() if verified_by else None,
        "data_origin": "test",
    })
    return rid


def _find_clear_segment_point(segs: list, exclude=()) -> tuple[str, float, float]:
    """Finds a segment midpoint that is strictly nearest to its own segment (>20m from all others)."""
    from raksh_path.api.pilot_routes import _distance_to_feature_m
    by_id = {f["id"]: f for f in segs}
    for f in segs:
        sid = f["id"]
        if sid in exclude:
            continue
        lat, lon = _midpoint(f)
        dists = {k: _distance_to_feature_m(lat, lon, feat) for k, feat in by_id.items()}
        own = dists[sid]
        others = min(d for k, d in dists.items() if k != sid)
        if own <= 50.0 and others - own > 20.0:
            return sid, lat, lon
    raise AssertionError("No non-ambiguous NH107 segment midpoint found")


def test_dataset_sha256_matches_expected():
    assert compute_features_sha256(_segments()) == EXPECTED_HASH
    s = client.get("/api/ml/corridor").json()
    assert s["dataset_sha256"] == EXPECTED_HASH
    assert s["dispatch_allowed"] is False


def test_write_auth_hash_ml_and_validity_rules(monkeypatch):
    sid = _segments()[0]["id"]
    _, cit_h = _hdr("rs-cit", "citizen", "rudraprayag")
    _, pry_h = _hdr("rs-pry", "dispatcher", "prayagraj")
    _, nul_h = _hdr("rs-nul", "dispatcher", None)
    _, rp_h = _hdr("rs-rp", "dispatcher", "rudraprayag")

    base = {"status": "OPEN", "evidence_source": "field_inspection", "dataset_sha256": EXPECTED_HASH}

    # Auth gates
    assert client.post(f"/api/ml/corridor/segments/{sid}/status", json=base).status_code == 401
    assert client.post(f"/api/ml/corridor/segments/{sid}/status", headers=cit_h, json=base).status_code == 403
    assert client.post(f"/api/ml/corridor/segments/{sid}/status", headers=pry_h, json=base).status_code == 403
    assert client.post(f"/api/ml/corridor/segments/{sid}/status", headers=nul_h, json=base).status_code == 403

    # Missing or mismatched dataset_sha256 -> 422
    assert client.post(f"/api/ml/corridor/segments/{sid}/status", headers=rp_h, json={"status": "OPEN", "evidence_source": "field_inspection"}).status_code == 422
    assert client.post(f"/api/ml/corridor/segments/{sid}/status", headers=rp_h, json={**base, "dataset_sha256": "badhash"}).status_code == 422

    # ML sources rejected
    for src in ("ml", "ml_model", "ai", "auto", "predicted_slide", "forecast"):
        assert client.post(f"/api/ml/corridor/segments/{sid}/status", headers=rp_h, json={**base, "evidence_source": src}).status_code == 422

    # Invalid segment_id -> 404
    assert client.post("/api/ml/corridor/segments/NH107-00000000000000000000/status", headers=rp_h, json=base).status_code == 404

    # > 2h expires_at -> 422
    too_long = (datetime.now(timezone.utc) + timedelta(hours=3)).isoformat()
    assert client.post(f"/api/ml/corridor/segments/{sid}/status", headers=rp_h, json={**base, "expires_at": too_long}).status_code == 422

    # Shorter validity (30 min) allowed
    short_exp = (datetime.now(timezone.utc) + timedelta(minutes=30)).isoformat()
    r_short = client.post(f"/api/ml/corridor/segments/{sid}/status", headers=rp_h, json={**base, "status": "CAUTION", "expires_at": short_exp})
    assert r_short.status_code == 200, r_short.text
    assert r_short.json()["dispatch_allowed"] is False

    # Configurable max validity (e.g. 60 min rejects 90 min)
    monkeypatch.setenv("ROAD_STATUS_MAX_VALIDITY_MINUTES", "60")
    exp_90 = (datetime.now(timezone.utc) + timedelta(minutes=90)).isoformat()
    assert client.post(f"/api/ml/corridor/segments/{sid}/status", headers=rp_h, json={**base, "expires_at": exp_90}).status_code == 422


def test_linked_report_validation_and_read_invalidation():
    segs = _segments()
    disp_uid, rp_h = _hdr("rs-rep-disp", "dispatcher", "rudraprayag")
    cit_uid, _ = _hdr("rs-rep-cit", "citizen", "rudraprayag")
    sid, lat, lon = _find_clear_segment_point(segs, exclude={segs[0]["id"], segs[10]["id"], segs[11]["id"], segs[12]["id"], segs[13]["id"]})
    other_sid = next(f["id"] for f in segs if f["id"] != sid)

    base = {"status": "CLOSED", "evidence_source": "field_inspection", "dataset_sha256": EXPECTED_HASH}

    # Unknown report_id -> 422
    r_unk = client.post(f"/api/ml/corridor/segments/{sid}/status", headers=rp_h, json={**base, "report_id": "FREP-UNKNOWN-000"})
    assert r_unk.status_code == 422 and "linked_report_missing" in r_unk.text

    # Unverified report -> 422
    rep_unv = _save_report("rudraprayag", lat, lon, verif_status="pending", verified_by=None)
    r_unv = client.post(f"/api/ml/corridor/segments/{sid}/status", headers=rp_h, json={**base, "report_id": rep_unv})
    assert r_unv.status_code == 422 and "linked_report_unverified" in r_unv.text

    # Verified by unauthorized citizen -> 422
    rep_bad_v = _save_report("rudraprayag", lat, lon, verif_status="verified", verified_by=cit_uid)
    r_bv = client.post(f"/api/ml/corridor/segments/{sid}/status", headers=rp_h, json={**base, "report_id": rep_bad_v})
    assert r_bv.status_code == 422 and "linked_report_verifier_unauthorized" in r_bv.text

    # Rejected report -> 422
    rep_rej = _save_report("rudraprayag", lat, lon, verif_status="rejected", verified_by=disp_uid)
    r_rej = client.post(f"/api/ml/corridor/segments/{sid}/status", headers=rp_h, json={**base, "report_id": rep_rej})
    assert r_rej.status_code == 422 and "linked_report_rejected" in r_rej.text

    # Other region report -> 422
    rep_oth = _save_report("prayagraj", lat, lon, verif_status="verified", verified_by=disp_uid)
    r_oth = client.post(f"/api/ml/corridor/segments/{sid}/status", headers=rp_h, json={**base, "report_id": rep_oth})
    assert r_oth.status_code == 422 and "linked_report_wrong_region" in r_oth.text

    # Wrong segment (GPS belongs to sid, caller targets other_sid) -> 422
    rep_valid = _save_report("rudraprayag", lat, lon, verif_status="verified", verified_by=disp_uid)
    r_ws = client.post(f"/api/ml/corridor/segments/{other_sid}/status", headers=rp_h, json={**base, "report_id": rep_valid})
    assert r_ws.status_code == 422

    # Ambiguous junction: find shared endpoint coordinate between two segments
    seen_pts = {}
    j_sid, j_lat, j_lon = None, None, None
    for f in segs:
        for pt in (f["geometry"]["coordinates"][0], f["geometry"]["coordinates"][-1]):
            key = (round(pt[0], 6), round(pt[1], 6))
            if key in seen_pts and seen_pts[key] != f["id"]:
                j_sid, j_lon, j_lat = f["id"], float(pt[0]), float(pt[1])
                break
            seen_pts[key] = f["id"]
        if j_sid:
            break
    if j_sid:
        rep_junc = _save_report("rudraprayag", j_lat, j_lon, verif_status="verified", verified_by=disp_uid)
        r_junc = client.post(f"/api/ml/corridor/segments/{j_sid}/status", headers=rp_h, json={**base, "report_id": rep_junc})
        assert r_junc.status_code == 422 and "linked_report_ambiguous_junction" in r_junc.text

    # Valid report -> 200 and visible on read
    r_ok = client.post(f"/api/ml/corridor/segments/{sid}/status", headers=rp_h, json={**base, "report_id": rep_valid})
    assert r_ok.status_code == 200, r_ok.text
    assert client.get(f"/api/ml/corridor/segments/{sid}").json()["properties"]["status"] == "CLOSED"

    # Reject the linked report later -> read MUST return UNKNOWN without falling back
    update_field_report_verification(rep_valid, "rejected", disp_uid, "False alarm")
    p_after = client.get(f"/api/ml/corridor/segments/{sid}").json()["properties"]
    assert p_after["status"] == "UNKNOWN"
    assert p_after["decision_reason"] == "linked_report_rejected"


def test_read_rechecks_conflict_authority_hash_expiry_no_fallback():
    segs = _segments()
    uid, rp_h = _hdr("rs-chk", "dispatcher", "rudraprayag")
    now = datetime.now(timezone.utc)
    base = {"evidence_source": "field_inspection", "dataset_sha256": EXPECTED_HASH}

    # Pick fresh segments distinct from segs[0]
    s1, s2, s3, s4 = segs[10]["id"], segs[11]["id"], segs[12]["id"], segs[13]["id"]

    # Conflict: CLOSED + OPEN on same segment -> UNKNOWN (conflicting_decisions)
    assert client.post(f"/api/ml/corridor/segments/{s1}/status", headers=rp_h, json={**base, "status": "CLOSED", "note": "Blocked"}).status_code == 200
    assert client.get(f"/api/ml/corridor/segments/{s1}").json()["properties"]["status"] == "CLOSED"
    assert client.post(f"/api/ml/corridor/segments/{s1}/status", headers=rp_h, json={**base, "status": "OPEN"}).status_code == 200
    p1_conf = client.get(f"/api/ml/corridor/segments/{s1}").json()["properties"]
    assert p1_conf["status"] == "UNKNOWN"
    assert p1_conf["decision_reason"] == "conflicting_decisions"

    # Dataset hash mismatch -> UNKNOWN (never falls back)
    record_road_status_event({
        "segment_id": s2, "status": "OPEN", "evidence_source": "field_inspection",
        "verifier_id": uid, "verifier_role": "dispatcher",
        "verified_at": (now - timedelta(minutes=10)).isoformat(),
        "expires_at": (now + timedelta(minutes=60)).isoformat(),
        "dataset_sha256": EXPECTED_HASH,
    })
    record_road_status_event({
        "segment_id": s2, "status": "OPEN", "evidence_source": "field_inspection",
        "verifier_id": uid, "verifier_role": "dispatcher",
        "verified_at": (now - timedelta(minutes=5)).isoformat(),
        "expires_at": (now + timedelta(minutes=60)).isoformat(),
        "dataset_sha256": "0" * 64,
    })
    p2 = client.get(f"/api/ml/corridor/segments/{s2}").json()["properties"]
    assert p2["status"] == "UNKNOWN"
    assert p2["decision_reason"] == "dataset_hash_mismatch"

    # Expired record -> UNKNOWN (never falls back)
    record_road_status_event({
        "segment_id": s3, "status": "OPEN", "evidence_source": "field_inspection",
        "verifier_id": uid, "verifier_role": "dispatcher",
        "verified_at": (now - timedelta(minutes=10)).isoformat(),
        "expires_at": (now + timedelta(minutes=60)).isoformat(),
        "dataset_sha256": EXPECTED_HASH,
    })
    record_road_status_event({
        "segment_id": s3, "status": "OPEN", "evidence_source": "field_inspection",
        "verifier_id": uid, "verifier_role": "dispatcher",
        "verified_at": (now - timedelta(hours=2)).isoformat(),
        "expires_at": (now - timedelta(minutes=1)).isoformat(),
        "dataset_sha256": EXPECTED_HASH,
    })
    p3 = client.get(f"/api/ml/corridor/segments/{s3}").json()["properties"]
    assert p3["status"] == "UNKNOWN"
    assert p3["decision_reason"] == "expired_or_invalid_time"

    # Verifier suspended -> UNKNOWN (not_authorized)
    rev_uid, rev_h = _hdr("rs-rev", "dispatcher", "rudraprayag")
    assert client.post(f"/api/ml/corridor/segments/{s4}/status", headers=rev_h, json={**base, "status": "OPEN"}).status_code == 200
    assert client.get(f"/api/ml/corridor/segments/{s4}").json()["properties"]["status"] == "OPEN"
    save_user_record({
        "user_id": rev_uid, "display_name": "Revoked", "roles": ["dispatcher"],
        "jurisdiction_id": "rudraprayag", "status": "suspended", "is_demo": True,
        "id_verification_status": "verified", "password_hash": hash_password("TestPass123!"),
    })
    p4 = client.get(f"/api/ml/corridor/segments/{s4}").json()["properties"]
    assert p4["status"] == "UNKNOWN"
    assert p4["decision_reason"] == "not_authorized"

    # History endpoint works for rudraprayag staff & no edge_id column exists
    assert client.get(f"/api/ml/corridor/segments/{s1}/status/history", headers=rp_h).status_code == 200
    conn = get_db_connection()
    try:
        cur = conn.cursor()
        for tbl in ("road_segment_status_events", "road_segment_status_current"):
            cur.execute(f"PRAGMA table_info({tbl})")
            cols = {dict(row)["name"] for row in cur.fetchall()}
            assert "edge_id" not in cols
    finally:
        conn.close()

"""
Tests for feature/road-status (reusing pilot_status.assess()):
- Exact SHA-256 of nh107_review.geojson features
- Authorised rudraprayag humans only; ML sources rejected
- Max validity 2 hours (shorter allowed, longer rejected, configurable)
- Every read rechecks expiry, verifier authority, conflict, and dataset hash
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
from raksh_path.db.database import record_road_status_event, get_db_connection

EXPECTED_HASH = "f890cc393d46303f50e0da46b5a6211b44d14bb37c2939a95e0fb594e7f1d35d"
client = TestClient(app, client=("road-status-tests", 50600))


def _segments() -> list:
    doc = json.loads(Path("backend/data/pilot/nh107_review.geojson").read_text(encoding="utf-8"))
    return doc["features"]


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


def test_dataset_sha256_matches_expected():
    assert compute_features_sha256(_segments()) == EXPECTED_HASH
    s = client.get("/api/ml/corridor").json()
    assert s["dataset_sha256"] == EXPECTED_HASH
    assert s["dispatch_allowed"] is False


def test_write_auth_ml_and_validity_rules(monkeypatch):
    sid = _segments()[0]["id"]
    _, cit_h = _hdr("rs-cit", "citizen", "rudraprayag")
    _, pry_h = _hdr("rs-pry", "dispatcher", "prayagraj")
    _, nul_h = _hdr("rs-nul", "dispatcher", None)
    _, rp_h = _hdr("rs-rp", "dispatcher", "rudraprayag")

    # Auth gates
    assert client.post(f"/api/ml/corridor/segments/{sid}/status", json={"status": "OPEN", "evidence_source": "field_inspection"}).status_code == 401
    assert client.post(f"/api/ml/corridor/segments/{sid}/status", headers=cit_h, json={"status": "OPEN", "evidence_source": "field_inspection"}).status_code == 403
    assert client.post(f"/api/ml/corridor/segments/{sid}/status", headers=pry_h, json={"status": "OPEN", "evidence_source": "field_inspection"}).status_code == 403
    assert client.post(f"/api/ml/corridor/segments/{sid}/status", headers=nul_h, json={"status": "OPEN", "evidence_source": "field_inspection"}).status_code == 403

    # ML sources rejected
    for src in ("ml", "ml_model", "ai", "auto", "predicted_slide", "forecast"):
        assert client.post(f"/api/ml/corridor/segments/{sid}/status", headers=rp_h, json={"status": "OPEN", "evidence_source": src}).status_code == 422

    # Invalid segment_id -> 404
    assert client.post("/api/ml/corridor/segments/NH107-00000000000000000000/status", headers=rp_h, json={"status": "OPEN", "evidence_source": "field_inspection"}).status_code == 404

    # Mismatched dataset_sha256 -> 422
    assert client.post(f"/api/ml/corridor/segments/{sid}/status", headers=rp_h, json={"status": "OPEN", "evidence_source": "field_inspection", "dataset_sha256": "badhash"}).status_code == 422

    # > 2h expires_at -> 422
    too_long = (datetime.now(timezone.utc) + timedelta(hours=3)).isoformat()
    assert client.post(f"/api/ml/corridor/segments/{sid}/status", headers=rp_h, json={"status": "OPEN", "evidence_source": "field_inspection", "expires_at": too_long}).status_code == 422

    # Shorter validity (30 min) allowed
    short_exp = (datetime.now(timezone.utc) + timedelta(minutes=30)).isoformat()
    r_short = client.post(f"/api/ml/corridor/segments/{sid}/status", headers=rp_h, json={"status": "CAUTION", "evidence_source": "field_inspection", "expires_at": short_exp})
    assert r_short.status_code == 200, r_short.text
    assert r_short.json()["dispatch_allowed"] is False

    # Configurable max validity (e.g. 60 min rejects 90 min)
    monkeypatch.setenv("ROAD_STATUS_MAX_VALIDITY_MINUTES", "60")
    exp_90 = (datetime.now(timezone.utc) + timedelta(minutes=90)).isoformat()
    assert client.post(f"/api/ml/corridor/segments/{sid}/status", headers=rp_h, json={"status": "OPEN", "evidence_source": "field_inspection", "expires_at": exp_90}).status_code == 422


def test_read_rechecks_conflict_authority_hash_expiry_no_fallback():
    segs = _segments()
    uid, rp_h = _hdr("rs-chk", "dispatcher", "rudraprayag")
    now = datetime.now(timezone.utc)

    # Segment 1: active valid CLOSED
    s1 = segs[1]["id"]
    r1 = client.post(f"/api/ml/corridor/segments/{s1}/status", headers=rp_h, json={"status": "CLOSED", "evidence_source": "field_inspection", "note": "Blocked"})
    assert r1.status_code == 200
    p1 = client.get(f"/api/ml/corridor/segments/{s1}").json()["properties"]
    assert p1["status"] == "CLOSED" and p1["dispatch_allowed"] is False

    # Segment 1 conflict: adding OPEN without resolving CLOSED -> UNKNOWN (conflicting_decisions)
    r1_conf = client.post(f"/api/ml/corridor/segments/{s1}/status", headers=rp_h, json={"status": "OPEN", "evidence_source": "ddma_notice"})
    assert r1_conf.status_code == 200
    p1_conf = client.get(f"/api/ml/corridor/segments/{s1}").json()["properties"]
    assert p1_conf["status"] == "UNKNOWN"
    assert p1_conf["decision_reason"] == "conflicting_decisions"

    # Segment 2: dataset hash mismatch -> UNKNOWN (never falls back)
    s2 = segs[2]["id"]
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

    # Segment 3: expired record -> UNKNOWN (never falls back to valid earlier record)
    s3 = segs[3]["id"]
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

    # Segment 4: verifier revoked/moved out of rudraprayag -> UNKNOWN (not_authorized)
    s4 = segs[4]["id"]
    rev_uid, rev_h = _hdr("rs-rev", "dispatcher", "rudraprayag")
    assert client.post(f"/api/ml/corridor/segments/{s4}/status", headers=rev_h, json={"status": "OPEN", "evidence_source": "field_inspection"}).status_code == 200
    assert client.get(f"/api/ml/corridor/segments/{s4}").json()["properties"]["status"] == "OPEN"
    # Revoke / suspend verifier in DB
    save_user_record({
        "user_id": rev_uid,
        "display_name": "Revoked",
        "roles": ["dispatcher"],
        "jurisdiction_id": "rudraprayag",
        "status": "suspended",
        "is_demo": True,
        "id_verification_status": "verified",
        "password_hash": hash_password("TestPass123!"),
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

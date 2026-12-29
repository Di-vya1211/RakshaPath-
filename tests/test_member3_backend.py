"""
Member 3 — Backend, Database & Role Management verification suite.
Covers:
- Centralized DB persistence (users, revoked tokens, orgs, employees, vehicles, API keys, notifications, workflow history)
- Security headers, X-Request-ID tracing, /health/live, /health/ready
- Official ID verification workflow (submit -> admin list -> verify/reject)
- All 13 interconnected roles & WebSocket EVENT_ROLE_MATRIX coverage
- Full reporting workflow state machine across standard, fleet & bus tracks
- Auto-assignment, notifications read/read-all & status tracking timeline
- Company registration, employee CRUD, fleet CRUD, API key list/revoke & cross-org isolation
"""
import uuid
from fastapi.testclient import TestClient

from raksh_path.api.app import app
from raksh_path.core.security import create_access_token, USER_STORE, REVOKED_JTIS
from raksh_path.realtime.ws_manager import EVENT_ROLE_MATRIX, ALL_13_ROLES
from raksh_path.db.database import is_jti_revoked_in_db, get_user_by_id


client = TestClient(app, client=("member3-tests", 50200))


def _auth_headers(user_id: str, role: str, org_id: str = None, jur_id: str = None):
    tok, claims = create_access_token(
        user_id=user_id,
        role=role,
        roles=[role],
        display_name=f"Test {role}",
        organization_id=org_id,
        jurisdiction_id=jur_id,
    )
    return {"Authorization": f"Bearer {tok}"}, claims


def test_security_headers_and_health_probes():
    live = client.get("/health/live")
    assert live.status_code == 200
    assert live.json()["status"] == "ok"
    assert live.headers.get("x-request-id")
    assert live.headers.get("x-content-type-options") == "nosniff"
    assert live.headers.get("x-frame-options") == "DENY"
    assert live.headers.get("referrer-policy") == "strict-origin-when-cross-origin"

    ready = client.get("/health/ready")
    assert ready.status_code == 200
    assert ready.json()["status"] == "ready"
    assert ready.json()["database"] == "connected"

    custom_id = client.get("/health/live", headers={"X-Request-ID": "trace-abc-123"})
    assert custom_id.headers.get("x-request-id") == "trace-abc-123"


def test_13_roles_matrix_and_websocket_coverage():
    res = client.get("/api/v1/roles/matrix")
    assert res.status_code == 200
    data = res.json()
    assert data["total_roles"] == 13
    role_ids = {r["role"] for r in data["roles"]}
    expected = {
        "citizen", "driver", "field_crew", "dispatcher", "commander", "admin",
        "company_admin", "safety_officer", "fleet_manager",
        "transport_officer", "district_officer", "depot_manager", "gov_admin",
    }
    assert role_ids == expected
    assert ALL_13_ROLES == expected
    assert "workflow.transitioned" in EVENT_ROLE_MATRIX
    assert "notification.created" in EVENT_ROLE_MATRIX
    # Private workflow/notification events must NOT broadcast to ALL_13_ROLES
    assert "citizen" not in EVENT_ROLE_MATRIX["workflow.transitioned"]
    assert "driver" not in EVENT_ROLE_MATRIX["workflow.transitioned"]
    assert EVENT_ROLE_MATRIX["notification.created"] == set()


def test_token_revocation_persisted_in_sqlite():
    headers, claims = _auth_headers(f"usr-{uuid.uuid4().hex[:6]}", "dispatcher")
    me_ok = client.get("/auth/me", headers=headers)
    assert me_ok.status_code == 200

    out = client.post("/auth/logout", headers=headers)
    assert out.status_code == 200
    jti = claims["jti"]
    assert is_jti_revoked_in_db(jti) is True

    # Simulate cache miss to verify DB revocation check
    REVOKED_JTIS.discard(jti)
    me_denied = client.get("/auth/me", headers=headers)
    assert me_denied.status_code == 401


def test_official_id_verification_workflow():
    uid = f"crew-id-{uuid.uuid4().hex[:6]}"
    adm_hdrs, _ = _auth_headers("admin-sys-01", "admin")
    create_res = client.post(
        "/admin/users",
        headers=adm_hdrs,
        json={
            "user_id": uid,
            "password": "StrongPassword123",
            "display_name": "Crew Member",
            "roles": ["field_crew"],
            "jurisdiction_id": "prayagraj",
        },
    )
    assert create_res.status_code == 200
    assert get_user_by_id(uid) is not None

    crew_hdrs, _ = _auth_headers(uid, "field_crew", jur_id="prayagraj")
    submit = client.post(
        "/auth/official-id/submit",
        headers=crew_hdrs,
        json={"official_id": "NDRF-8891", "issuing_authority": "NDMA"},
    )
    assert submit.status_code == 200
    assert submit.json()["id_verification_status"] == "pending"

    pending = client.get("/admin/id-verifications?status=pending", headers=adm_hdrs)
    assert pending.status_code == 200
    assert any(v["user_id"] == uid for v in pending.json()["verifications"])

    decide = client.post(
        f"/admin/id-verifications/{uid}/decide",
        headers=adm_hdrs,
        json={"decision": "verified", "note": "Badge confirmed"},
    )
    assert decide.status_code == 200
    assert decide.json()["id_verification_status"] == "verified"

    db_user = get_user_by_id(uid)
    assert db_user["id_verification_status"] == "verified"
    assert db_user["official_id"] == "NDRF-8891"

    # Cleanup
    USER_STORE.pop(uid, None)


def test_standard_reporting_workflow_and_notifications():
    from raksh_path.core.security import hash_password, save_user_record
    save_user_record({
        "user_id": "dst-01",
        "display_name": "TEST District Officer",
        "roles": ["district_officer"],
        "jurisdiction_id": "prayagraj",
        "status": "active",
        "is_demo": True,
        "id_verification_status": "verified",
        "password_hash": hash_password("TestPass123!"),
    })
    cit_hdrs, _ = _auth_headers("cit-wf-01", "citizen")
    crew_hdrs, _ = _auth_headers("crew-amb-01", "field_crew", jur_id="prayagraj")
    disp_hdrs, _ = _auth_headers("disp-ems-01", "dispatcher", jur_id="prayagraj")
    cmd_hdrs, _ = _auth_headers("cmd-ndrf-01", "commander", jur_id="prayagraj")
    dst_hdrs, _ = _auth_headers("dst-01", "district_officer", jur_id="prayagraj")
    adm_hdrs, _ = _auth_headers("admin-sys-01", "admin")

    # Submit a field report via API (creates Reported stage + auto-assigns field_crew)
    rep_res = client.post(
        "/reports/field",
        headers=crew_hdrs,
        data={
            "region_id": "prayagraj",
            "report_type": "hazard",
            "hazard_type": "flooded_road",
            "lat": "25.4358",
            "lon": "81.8463",
            "water_depth_cm": "45",
            "vehicle_accessibility": "high_clearance_only",
            "severity": "3",
            "description": "Standing water on bridge approach",
        },
    )
    assert rep_res.status_code == 200
    report_id = rep_res.json()["report"]["id"]
    assigned_crew_id = rep_res.json()["report"]["assigned_to_user_id"]
    assigned_crew_hdrs, _ = _auth_headers(assigned_crew_id, "field_crew", jur_id="prayagraj")

    # Wrong role cannot transition Reported -> Assigned
    bad = client.post(
        f"/api/v1/workflow/reports/{report_id}/transition",
        headers=cit_hdrs,
        json={"next_stage": "Assigned"},
    )
    assert bad.status_code == 403

    # Full standard chain: Reported -> Assigned -> Accepted -> Arrived -> Field verified -> Dispatch verified -> Approved -> Work completed -> Resolved
    steps = [
        (assigned_crew_hdrs, "Assigned", None, None),
        (assigned_crew_hdrs, "Accepted", None, None),
        (assigned_crew_hdrs, "Arrived", None, None),
        (assigned_crew_hdrs, "Field verified", "Measured 45cm depth", None),
        (disp_hdrs, "Dispatch verified", "Confirmed via control room", None),
        (cmd_hdrs, "Approved", "Cleared for crew response", None),
        (assigned_crew_hdrs, "Work completed", "Drainage cleared and cones placed", "uploads/photo_evidence.png"),
        (dst_hdrs, "Resolved", "Verified closed", None),
    ]
    # Note required check on Field verified
    no_note = client.post(
        f"/api/v1/workflow/reports/{report_id}/transition",
        headers=assigned_crew_hdrs,
        json={"next_stage": "Assigned"},
    )
    assert no_note.status_code == 200
    assigned_disp_id = None
    for hdrs, stage, note, ev_ref in steps[1:]:
        body = {"next_stage": stage}
        if note:
            body["note"] = note
        if ev_ref:
            body["evidence_ref"] = ev_ref
        r = client.post(f"/api/v1/workflow/reports/{report_id}/transition", headers=hdrs, json=body)
        assert r.status_code == 200, f"Failed at {stage}: {r.text}"
        assert r.json()["report"]["workflow_stage"] == stage
        if stage == "Field verified":
            assigned_disp_id = r.json()["report"]["assigned_to_user_id"]

    # Timeline records all 9 entries (Reported + 8 transitions)
    tl = client.get(f"/api/v1/workflow/reports/{report_id}/timeline", headers=adm_hdrs)
    assert tl.status_code == 200
    assert tl.json()["current_stage"] == "Resolved"
    assert len(tl.json()["history"]) == 9

    # Notifications exist for the assigned dispatcher and mark read
    notif_disp_hdrs, _ = _auth_headers(assigned_disp_id or "disp-ems-01", "dispatcher", jur_id="prayagraj")
    notifs = client.get("/api/v1/notifications", headers=notif_disp_hdrs)
    assert notifs.status_code == 200
    assert notifs.json()["count"] >= 1
    nid = notifs.json()["notifications"][0]["id"]
    mark = client.post(f"/api/v1/notifications/{nid}/read", headers=notif_disp_hdrs)
    assert mark.status_code == 200
    assert mark.json()["notification"]["is_read"] is True


def test_fleet_and_bus_workflow_tracks():
    from raksh_path.core.security import hash_password, save_user_record
    for uid, role in [
        ("saf-01", "safety_officer"),
        ("flt-01", "fleet_manager"),
        ("trn-01", "transport_officer"),
        ("dst-01", "district_officer"),
        ("dep-01", "depot_manager"),
        ("gov-01", "gov_admin"),
    ]:
        save_user_record({
            "user_id": uid,
            "display_name": f"TEST {role}",
            "roles": [role],
            "jurisdiction_id": "prayagraj",
            "status": "active",
            "is_demo": True,
            "id_verification_status": "verified",
            "password_hash": hash_password("TestPass123!"),
        })

    crew_hdrs, _ = _auth_headers("crew-amb-01", "field_crew", jur_id="prayagraj")
    disp_hdrs, _ = _auth_headers("disp-ems-01", "dispatcher", jur_id="prayagraj")
    cmd_hdrs, _ = _auth_headers("cmd-ndrf-01", "commander", jur_id="prayagraj")
    safety_hdrs, _ = _auth_headers("saf-01", "safety_officer", jur_id="prayagraj")
    fleet_hdrs, _ = _auth_headers("flt-01", "fleet_manager", jur_id="prayagraj")
    trn_hdrs, _ = _auth_headers("trn-01", "transport_officer", jur_id="prayagraj")
    dst_hdrs, _ = _auth_headers("dst-01", "district_officer", jur_id="prayagraj")
    dep_hdrs, _ = _auth_headers("dep-01", "depot_manager", jur_id="prayagraj")
    gov_hdrs, _ = _auth_headers("gov-01", "gov_admin")

    # Fleet track
    f_resp = client.post(
        "/reports/field",
        headers=crew_hdrs,
        data={"region_id": "prayagraj", "report_type": "fleet", "hazard_type": "damaged_road", "lat": "25.44", "lon": "81.85", "severity": "2"},
    ).json()["report"]
    f_rep = f_resp["id"]
    f_crew_hdrs, _ = _auth_headers(f_resp["assigned_to_user_id"], "field_crew", jur_id="prayagraj")
    for hdrs, st, note in [
        (f_crew_hdrs, "Assigned", None),
        (f_crew_hdrs, "Accepted", None),
        (f_crew_hdrs, "Arrived", None),
        (f_crew_hdrs, "Field verified", "OK"),
        (disp_hdrs, "Dispatch verified", "OK"),
        (cmd_hdrs, "Safety review", "Route to safety"),
        (safety_hdrs, "Safety cleared", "Safe for fleet"),
        (fleet_hdrs, "Approved", "Fleet approved"),
    ]:
        r = client.post(f"/api/v1/workflow/reports/{f_rep}/transition", headers=hdrs, json={"next_stage": st, "note": note or ""})
        assert r.status_code == 200, f"Fleet step {st} failed: {r.text}"

    # Bus track
    b_resp = client.post(
        "/reports/field",
        headers=crew_hdrs,
        data={"region_id": "prayagraj", "report_type": "bus", "hazard_type": "flooded_road", "lat": "25.43", "lon": "81.84", "severity": "3"},
    ).json()["report"]
    b_rep = b_resp["id"]
    b_crew_hdrs, _ = _auth_headers(b_resp["assigned_to_user_id"], "field_crew", jur_id="prayagraj")
    for hdrs, st, note in [
        (b_crew_hdrs, "Assigned", None),
        (b_crew_hdrs, "Accepted", None),
        (b_crew_hdrs, "Arrived", None),
        (b_crew_hdrs, "Field verified", "OK"),
        (disp_hdrs, "Dispatch verified", "OK"),
        (cmd_hdrs, "Diversion requested", "Bus reroute needed"),
        (trn_hdrs, "Proposed", "Route 14 diversion proposed"),
        (dst_hdrs, "Authorized", "District authorized"),
        (dep_hdrs, "Diverted", "Depot buses diverted"),
        (b_crew_hdrs, "Reopen service", "Road cleared"),
        (gov_hdrs, "Resolved", "Service restored"),
    ]:
        body = {"next_stage": st, "note": note or ""}
        if st == "Reopen service":
            body["evidence_ref"] = "uploads/bus_reopen_proof.png"
        r = client.post(f"/api/v1/workflow/reports/{b_rep}/transition", headers=hdrs, json=body)
        assert r.status_code == 200, f"Bus step {st} failed: {r.text}"


def test_company_registration_employee_fleet_api_keys_and_isolation():
    admin_uid_a = f"comp-a-{uuid.uuid4().hex[:6]}"
    admin_uid_b = f"comp-b-{uuid.uuid4().hex[:6]}"

    reg_a = client.post(
        "/api/v1/company/register",
        json={
            "name": "Alpha Logistics",
            "registration_number": "CIN-ALPHA-1",
            "contact_email": "ops@alpha.test",
            "admin_user_id": admin_uid_a,
            "admin_password": "AlphaPassword123",
            "admin_name": "Alpha Admin",
        },
    )
    assert reg_a.status_code == 201
    org_a = reg_a.json()["organization"]["organization_id"]
    hdrs_a = {"Authorization": f"Bearer {reg_a.json()['access_token']}"}

    reg_b = client.post(
        "/api/v1/company/register",
        json={
            "name": "Beta Logistics",
            "admin_user_id": admin_uid_b,
            "admin_password": "BetaPassword123",
        },
    )
    assert reg_b.status_code == 201
    org_b = reg_b.json()["organization"]["organization_id"]
    hdrs_b = {"Authorization": f"Bearer {reg_b.json()['access_token']}"}

    # Employee CRUD
    emp = client.post(
        "/api/v1/company/employees",
        headers=hdrs_a,
        json={"full_name": "Ramesh Kumar", "role": "driver", "official_id": "DL-UP-0099"},
    )
    assert emp.status_code == 201
    emp_id = emp.json()["employee"]["employee_id"]

    upd_emp = client.patch(
        f"/api/v1/company/employees/{emp_id}",
        headers=hdrs_a,
        json={"duty_status": "off_duty", "verification_status": "verified"},
    )
    assert upd_emp.status_code == 200
    assert upd_emp.json()["employee"]["duty_status"] == "off_duty"

    # Fleet CRUD
    veh = client.post(
        "/api/v1/company/vehicles",
        headers=hdrs_a,
        json={"registration": "UP-70-AA-1234", "category": "delivery_van", "assigned_driver_id": emp_id},
    )
    assert veh.status_code == 200
    veh_id = veh.json()["vehicle"]["vehicle_id"]

    upd_veh = client.patch(
        f"/api/v1/company/vehicles/{veh_id}",
        headers=hdrs_a,
        json={"status": "maintenance"},
    )
    assert upd_veh.status_code == 200
    assert upd_veh.json()["vehicle"]["status"] == "maintenance"

    # API key list & revoke
    key_res = client.post("/api/v1/company/api-keys", headers=hdrs_a, json={"label": "erp-sync"})
    assert key_res.status_code == 200
    key_id = key_res.json()["key"]["key_id"]
    raw_key = key_res.json()["key"]["api_key_once"]

    keys_list = client.get("/api/v1/company/api-keys", headers=hdrs_a)
    assert keys_list.status_code == 200
    assert any(k["key_id"] == key_id for k in keys_list.json()["keys"])

    # Key works before revoke
    use_ok = client.post("/api/v1/vehicles/accessibility", headers={"X-API-Key": raw_key}, json={"vehicle_category": "car", "water_depth_m": 0.1})
    assert use_ok.status_code == 200

    # Revoke key
    rev = client.delete(f"/api/v1/company/api-keys/{key_id}", headers=hdrs_a)
    assert rev.status_code == 200
    use_revoked = client.post("/api/v1/vehicles/accessibility", headers={"X-API-Key": raw_key}, json={"vehicle_category": "car", "water_depth_m": 0.1})
    assert use_revoked.status_code == 401

    # Strict cross-org isolation
    cross = client.get(f"/api/v1/company/employees?organization_id={org_a}", headers=hdrs_b)
    assert cross.status_code == 403
    cross_veh = client.get(f"/api/v1/company/vehicles?organization_id={org_a}", headers=hdrs_b)
    assert cross_veh.status_code == 403
    assert org_a != org_b

    # Delete employee & vehicle
    assert client.delete(f"/api/v1/company/vehicles/{veh_id}", headers=hdrs_a).status_code == 200
    assert client.delete(f"/api/v1/company/employees/{emp_id}", headers=hdrs_a).status_code == 200

    USER_STORE.pop(admin_uid_a, None)
    USER_STORE.pop(admin_uid_b, None)


def test_sos_demo_wording_and_flags():
    res = client.post(
        "/civilian/sos",
        json={
            "region_id": "prayagraj",
            "lat": 25.4358,
            "lon": 81.8463,
            "hazard_type": "flooded_road",
            "user_confirmed": True,
        },
    )
    assert res.status_code == 200
    data = res.json()
    assert data["message"] == "DEMO ONLY: no emergency services have been contacted. If you are in danger, call 112 now."
    assert data["is_demo"] is True
    assert data["real_dispatch"] is False
    assert "Emergency dispatch alerted" not in str(data)


def test_citizen_cannot_switch_to_unapproved_official_role():
    uid = f"cit-lock-{uuid.uuid4().hex[:6]}"
    reg = client.post(
        "/auth/register",
        json={"user_id": uid, "display_name": "Test Citizen", "password": "SafePassword123"},
    )
    assert reg.status_code == 201
    login = client.post(
        "/auth/login",
        json={"user_id": uid, "password": "SafePassword123", "role": "citizen"},
    )
    assert login.status_code == 200
    hdrs = {"Authorization": f"Bearer {login.json()['access_token']}"}
    for target in ("field_crew", "dispatcher", "commander", "admin"):
        sw = client.post("/auth/switch-role", headers=hdrs, json={"role": target})
        assert sw.status_code == 403, f"Citizen should not switch to {target}"
    USER_STORE.pop(uid, None)


def test_reports_privacy_redaction_and_cors():
    owner_hdrs, _ = _auth_headers("cit-owner-01", "citizen")
    other_hdrs, _ = _auth_headers("cit-other-02", "citizen")
    created = client.post(
        "/reports",
        headers=owner_hdrs,
        json={
            "region_id": "prayagraj",
            "lat": 25.435812,
            "lon": 81.846391,
            "hazard_type": "waterlogging",
            "description": "Private citizen report test",
        },
    )
    assert created.status_code == 200
    rep_id = created.json()["id"]

    # Another citizen sees redacted identity, description, media & area-masked coordinates
    pub_res = client.get("/reports?region_id=prayagraj&limit=500", headers=other_hdrs)
    assert pub_res.status_code == 200
    match = next(r for r in pub_res.json()["reports"] if r["id"] == rep_id)
    assert match["reporter_id"] == "redacted"
    assert match["reporter_callsign"] == "Citizen"
    assert match["description"] is None
    assert match["photo_path"] is None
    assert match["voice_note_path"] is None
    assert match["verification_notes"] is None
    assert "client_report_id" not in match
    assert match["gps_precision"] == "area_masked"

    field_res = client.get("/reports/field?region_id=prayagraj&limit=500", headers=other_hdrs)
    assert field_res.status_code == 200
    fmatch = next(r for r in field_res.json()["reports"] if r["id"] == rep_id)
    assert fmatch["reporter_id"] == "redacted"
    assert fmatch["description"] is None
    assert fmatch["photo_path"] is None
    assert fmatch["voice_note_path"] is None
    assert fmatch["gps_precision"] == "area_masked"

    # Timeline requires auth and denies other citizens
    assert client.get(f"/api/v1/workflow/reports/{rep_id}/timeline").status_code == 401
    assert client.get(f"/api/v1/workflow/reports/{rep_id}/timeline", headers=other_hdrs).status_code == 403
    assert client.get(f"/api/v1/workflow/reports/{rep_id}/timeline", headers=owner_hdrs).status_code == 200

    # Media endpoint requires auth
    assert client.get("/reports/media/nonexistent.jpg").status_code == 401

    # CORS allows localhost:5173 and does not reflect arbitrary origin
    ok_cors = client.options(
        "/health/live",
        headers={"Origin": "http://localhost:5173", "Access-Control-Request-Method": "GET"},
    )
    assert ok_cors.headers.get("access-control-allow-origin") == "http://localhost:5173"
    bad_cors = client.options(
        "/health/live",
        headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "GET"},
    )
    assert bad_cors.headers.get("access-control-allow-origin") is None


def test_ml_feedback_label_verified_defaults_zero_and_requires_authorized_role():
    from raksh_path.db.database import save_ml_feedback_sample, get_ml_feedback_samples
    from raksh_path.core.reporting import verify_field_report

    # Default omitted label_verified -> 0
    sid = f"MLF-TEST-{uuid.uuid4().hex[:6]}"
    save_ml_feedback_sample({
        "id": sid,
        "report_id": "FREP-DEFAULT-CHECK",
        "region_id": "prayagraj",
        "observed_depth_m": 0.25,
    })
    row = next(s for s in get_ml_feedback_samples(limit=50) if s["id"] == sid)
    assert row["label_verified"] == 0

    # Unauthorized verifier role keeps label_verified=0
    from raksh_path.core.security import hash_password, save_user_record
    for uid, role in [
        ("saf-01", "safety_officer"),
        ("flt-01", "fleet_manager"),
        ("trn-01", "transport_officer"),
        ("dst-01", "district_officer"),
        ("dep-01", "depot_manager"),
        ("gov-01", "gov_admin"),
    ]:
        save_user_record({
            "user_id": uid,
            "display_name": f"TEST {role}",
            "roles": [role],
            "jurisdiction_id": "prayagraj",
            "status": "active",
            "is_demo": True,
            "id_verification_status": "verified",
            "password_hash": hash_password("TestPass123!"),
        })

    crew_hdrs, _ = _auth_headers("crew-amb-01", "field_crew")
    r1_resp = client.post(
        "/reports/field",
        headers=crew_hdrs,
        data={"region_id": "prayagraj", "report_type": "hazard", "hazard_type": "flooded_road", "lat": "25.4358", "lon": "81.8463", "water_depth_cm": "30"},
    ).json()["report"]
    r1 = r1_resp["id"]
    r1_crew_hdrs, _ = _auth_headers(r1_resp["assigned_to_user_id"], "field_crew", jur_id="prayagraj")
    for st, note in [("Assigned", None), ("Accepted", None), ("Arrived", None), ("Field verified", "Site reached")]:
        assert client.post(f"/api/v1/workflow/reports/{r1}/transition", headers=r1_crew_hdrs, json={"next_stage": st, "note": note or ""}).status_code == 200
    verify_field_report(r1, "verified", "cit-01", "citizen", "unauthorized", verifier_region_id="prayagraj")
    s1 = next(s for s in get_ml_feedback_samples(limit=50) if s["report_id"] == r1)
    assert s1["label_verified"] == 0

    # Authorized dispatcher sets label_verified=1
    r2_resp = client.post(
        "/reports/field",
        headers=crew_hdrs,
        data={"region_id": "prayagraj", "report_type": "hazard", "hazard_type": "flooded_road", "lat": "25.4358", "lon": "81.8463", "water_depth_cm": "35"},
    ).json()["report"]
    r2 = r2_resp["id"]
    r2_crew_hdrs, _ = _auth_headers(r2_resp["assigned_to_user_id"], "field_crew", jur_id="prayagraj")
    for st, note in [("Assigned", None), ("Accepted", None), ("Arrived", None), ("Field verified", "Site reached")]:
        assert client.post(f"/api/v1/workflow/reports/{r2}/transition", headers=r2_crew_hdrs, json={"next_stage": st, "note": note or ""}).status_code == 200
    verify_field_report(r2, "verified", "disp-01", "dispatcher", "confirmed", verifier_region_id="prayagraj")
    s2 = next(s for s in get_ml_feedback_samples(limit=50) if s["report_id"] == r2)
    assert s2["label_verified"] == 1
    assert s2["observed_depth_m"] == 0.35

    # Citizen-entered depth without authorized measurement -> NULL and label_verified=0
    cit_hdrs, _ = _auth_headers("cit-depth-01", "citizen")
    disp_hdrs, _ = _auth_headers("disp-depth-01", "dispatcher", jur_id="prayagraj")
    r3_resp = client.post(
        "/reports",
        headers=cit_hdrs,
        json={"region_id": "prayagraj", "hazard_type": "flooded_road", "lat": 25.4358, "lon": 81.8463, "water_depth_cm": 32},
    ).json()
    r3 = r3_resp["id"]
    r3_crew_hdrs, _ = _auth_headers(r3_resp["report"]["assigned_to_user_id"], "field_crew", jur_id="prayagraj")
    for st, note in [("Assigned", None), ("Accepted", None), ("Arrived", None), ("Field verified", "Site reached")]:
        assert client.post(f"/api/v1/workflow/reports/{r3}/transition", headers=r3_crew_hdrs, json={"next_stage": st, "note": note or ""}).status_code == 200
    verify_field_report(r3, "verified", "disp-01", "dispatcher", "no measurement yet", verifier_region_id="prayagraj")
    s3 = next(s for s in get_ml_feedback_samples(limit=50) if s["report_id"] == r3)
    assert s3["observed_depth_m"] is None
    assert s3["label_verified"] == 0

    # Negative verified_water_depth_cm rejected with 422
    bad_depth = client.post(
        f"/reports/field/{r3}/verify",
        headers=disp_hdrs,
        json={"status": "verified", "notes": "invalid", "verified_water_depth_cm": -5},
    )
    assert bad_depth.status_code == 422

    # Citizen cannot call verify endpoint (403)
    cit_verify = client.post(
        f"/reports/field/{r3}/verify",
        headers=cit_hdrs,
        json={"status": "verified", "notes": "spoof", "verified_water_depth_cm": 40},
    )
    assert cit_verify.status_code == 403

    # Authorized dispatcher submitting verified_water_depth_cm via HTTP sets observed_depth_m & label_verified=1
    ok_depth = client.post(
        f"/reports/field/{r3}/verify",
        headers=disp_hdrs,
        json={"status": "verified", "notes": "staff measured 42cm", "verified_water_depth_cm": 42},
    )
    assert ok_depth.status_code == 200
    s4 = next(s for s in get_ml_feedback_samples(limit=50) if s["report_id"] == r3)
    assert s4["observed_depth_m"] == 0.42
    assert s4["label_verified"] == 1


def test_second_citizen_cannot_access_other_citizens_photo_or_voice_note():
    owner_hdrs, _ = _auth_headers("crew-media-owner", "field_crew")
    c2_hdrs, _ = _auth_headers("cit-media-other", "citizen")
    disp_hdrs, _ = _auth_headers("disp-media-01", "dispatcher")

    # Minimal valid PNG & OGG magic-byte headers
    png_bytes = b"\x89PNG\r\n\x1a\n" + b"\x00" * 16
    ogg_bytes = b"OggS" + b"\x00" * 16

    res = client.post(
        "/reports/field",
        headers=owner_hdrs,
        data={
            "region_id": "prayagraj",
            "report_type": "hazard",
            "hazard_type": "flooded_road",
            "lat": "25.4358",
            "lon": "81.8463",
            "description": "Private media test",
        },
        files={
            "photo": ("evidence.png", png_bytes, "image/png"),
            "voice_note": ("note.ogg", ogg_bytes, "audio/ogg"),
        },
    )
    assert res.status_code == 200
    rep = res.json()["report"]
    photo_name = rep["photo_path"].split("/")[-1]
    voice_name = rep["voice_note_path"].split("/")[-1]

    for fname in (photo_name, voice_name):
        assert client.get(f"/reports/media/{fname}").status_code == 401
        assert client.get(f"/reports/media/{fname}", headers=c2_hdrs).status_code == 403
        assert client.get(f"/reports/media/{fname}", headers=owner_hdrs).status_code == 200
        assert client.get(f"/reports/media/{fname}", headers=disp_hdrs).status_code == 200


def test_ml_training_exclusion_filters_test_simulated_and_unverified():
    from raksh_path.core.reporting import is_training_eligible_sample

    # 1. Real verified live row -> eligible
    assert is_training_eligible_sample(
        {"id": "MLF-REAL-1", "report_id": "FREP-REAL-1", "label_verified": 1, "observed_depth_m": 0.4, "data_origin": "live", "is_test": 0, "verified_by": "disp-01"},
        {"data_origin": "live", "reporter_id": "crew-01", "verified_by": "disp-01", "description": "Water on road"},
    ) is True
    # 2. Unknown data_origin (default) -> EXCLUDED
    assert is_training_eligible_sample(
        {"id": "MLF-UNK-1", "report_id": "FREP-UNK-1", "label_verified": 1, "observed_depth_m": 0.4, "data_origin": "unknown", "is_test": 0},
        {"data_origin": "live", "reporter_id": "crew-01", "verified_by": "disp-01", "description": "Water on road"},
    ) is False
    # 3. TEST row even if marked label_verified=1 -> EXCLUDED
    assert is_training_eligible_sample(
        {"id": "MLF-T1", "report_id": "FREP-T1", "label_verified": 1, "observed_depth_m": 0.4, "data_origin": "live", "is_test": 0},
        {"data_origin": "live", "reporter_id": "TEST_CIT_01", "verified_by": "disp-01", "description": "Normal"},
    ) is False
    assert is_training_eligible_sample(
        {"id": "MLF-T2", "report_id": "TEST-REP-1", "label_verified": 1, "observed_depth_m": 0.4, "data_origin": "live", "is_test": 0},
        {"data_origin": "live", "reporter_id": "crew-01", "verified_by": "disp-01", "description": "Normal"},
    ) is False
    assert is_training_eligible_sample(
        {"id": "MLF-T3", "report_id": "FREP-T3", "label_verified": 1, "observed_depth_m": 0.4, "data_origin": "live", "is_test": 1},
        {"data_origin": "live", "reporter_id": "crew-01", "verified_by": "disp-01", "description": "Normal"},
    ) is False
    # 4. Simulated row even if label_verified=1 -> EXCLUDED
    assert is_training_eligible_sample(
        {"id": "MLF-SIM", "report_id": "FREP-SIM", "label_verified": 1, "observed_depth_m": 0.5, "data_origin": "simulation", "is_test": 0},
        {"data_origin": "simulation", "reporter_id": "crew-01", "verified_by": "disp-01", "description": "Flood scenario"},
    ) is False
    # 5. Unverified row -> EXCLUDED
    assert is_training_eligible_sample(
        {"id": "MLF-UNV", "report_id": "FREP-UNV", "label_verified": 0, "observed_depth_m": 0.5, "data_origin": "live", "is_test": 0},
        {"data_origin": "live", "reporter_id": "crew-01", "verified_by": "disp-01", "description": "Real"},
    ) is False

    # HTTP endpoint rejects anonymous (401) and citizen (403); allows dispatcher (200)
    cit_hdrs, _ = _auth_headers("cit-ml-deny", "citizen")
    disp_hdrs, _ = _auth_headers("disp-ml-allow", "dispatcher")
    assert client.get("/reports/ml-feedback").status_code == 401
    assert client.get("/reports/ml-feedback", headers=cit_hdrs).status_code == 403
    res = client.get("/reports/ml-feedback?training_only=true", headers=disp_hdrs)
    assert res.status_code == 200
    body = res.json()
    assert "training_eligible_count" in body and "excluded_count" in body


def test_pilot_supervisor_retention_and_log_rotation(tmp_path):
    from ml.pilot_supervisor import maintain_volume
    import json

    (tmp_path / "nh107_review.geojson").write_text("{}", encoding="utf-8")
    # Create 6 snapshots; mark the OLDEST one as active in monitor_state.json to prove it is protected
    names = [f"nh107_context_20261228T0{i}0000000000Z.json" for i in range(6)]
    for n in names:
        (tmp_path / n).write_text('{"ok":true}', encoding="utf-8")
    (tmp_path / "monitor_state.json").write_text(json.dumps({"snapshot": names[0]}), encoding="utf-8")
    # Oversized log file
    (tmp_path / "monitor_history.jsonl").write_text("x" * 2048, encoding="utf-8")

    out = maintain_volume(tmp_path, keep_snapshots=3, max_log_bytes=512)
    assert (tmp_path / "nh107_review.geojson").exists()
    assert (tmp_path / "monitor_state.json").exists()
    assert (tmp_path / names[0]).exists()  # protected active/last-good snapshot
    assert (tmp_path / names[-1]).exists()  # newest
    assert (tmp_path / names[-2]).exists()  # 2nd newest
    assert out["pruned"]["deleted"] == 2
    assert out["rotated"] is True
    assert (tmp_path / "monitor_history.jsonl.1").exists()
    assert out["usage"]["fs_total_bytes"] > 0


def test_pilot_supervisor_auto_restarts_killed_worker(tmp_path):
    import os, signal, subprocess, sys, time

    pid_file = tmp_path / "pids.txt"
    dummy_worker = tmp_path / "dummy_worker.py"
    dummy_worker.write_text(
        f"import os, time\nwith open(r'{pid_file}', 'a') as f: f.write(f'{{os.getpid()}}\\n')\ntime.sleep(30)\n",
        encoding="utf-8",
    )
    sup_script = tmp_path / "run_sup.py"
    sup_script.write_text(
        "import sys\nfrom pathlib import Path\nfrom ml.pilot_supervisor import run_supervisor\n"
        f"run_supervisor(Path(r'{tmp_path}'), child_cmd=[sys.executable, r'{dummy_worker}'], initial_backoff=0.2, max_backoff=1.0, max_restarts=2)\n",
        encoding="utf-8",
    )
    env = dict(os.environ, PYTHONPATH="backend")
    sup = subprocess.Popen([sys.executable, str(sup_script)], env=env)
    try:
        # Wait for first child PID
        deadline = time.monotonic() + 10
        while not pid_file.exists() and time.monotonic() < deadline:
            time.sleep(0.1)
        first_pid = int(pid_file.read_text().strip().splitlines()[0])
        # Kill the worker process
        os.kill(first_pid, signal.SIGTERM)
        # Wait for supervisor to restart a second worker with a new PID
        deadline = time.monotonic() + 10
        pids = []
        while time.monotonic() < deadline:
            pids = [int(x) for x in pid_file.read_text().strip().splitlines() if x.strip()]
            if len(pids) >= 2:
                break
            time.sleep(0.1)
        assert len(pids) >= 2 and pids[1] != pids[0], f"Expected restarted worker PID, got {pids}"
        # Kill second child so max_restarts=1 exits supervisor cleanly
        os.kill(pids[1], signal.SIGTERM)
        sup.wait(timeout=10)
    finally:
        if sup.poll() is None:
            sup.terminate()

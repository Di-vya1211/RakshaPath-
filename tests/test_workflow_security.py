"""
Comprehensive security & stage-gate tests for feature/workflow-security:
- Exact order: Citizen -> assigned Field Crew -> Dispatcher -> Commander
  -> assigned Field Team -> Final Authority (admin) -> Resolved -> original Citizen
- Allowed and denied access at every stage (role, region, assignment, skipped stage)
- Direct verify bypass blocked on POST /reports/field/{id}/verify and PATCH /reports/{id}
- Anonymous users never receive field_crew identity
- Workflow/assignment initialization failure returns 503 (never silent success)
- Authorized, audited reassignment (and denied unauthorized/invalid reassignment)
- Completion evidence required before Work completed
- Private resolution notification delivered ONLY to original citizen (not other citizens)
- WebSocket broadcast isolation (private events vs public hazard warnings)
- Configurable FINAL_AUTHORITY_ROLE
"""
import asyncio
import uuid
import pytest
from unittest.mock import patch
from fastapi.testclient import TestClient

from raksh_path.api.app import app
from raksh_path.core.security import create_access_token, hash_password, save_user_record
from raksh_path.core.workflow_engine import (
    get_final_authority_role,
    get_allowed_decisions,
)
from raksh_path.realtime.ws_manager import (
    WebSocketManager,
    EVENT_ROLE_MATRIX,
    PUBLIC_EVENTS,
)

client = TestClient(app, client=("workflow-security-tests", 50300))


def _make_user(prefix: str, role: str, region_id: str = "prayagraj") -> dict:
    uid = f"{prefix}-{uuid.uuid4().hex[:6]}"
    save_user_record({
        "user_id": uid,
        "display_name": f"TEST {role} {uid}",
        "roles": [role],
        "jurisdiction_id": region_id,
        "status": "active",
        "is_demo": True,
        "id_verification_status": "verified",
        "password_hash": hash_password("TestPass123!"),
    })
    tok, _ = create_access_token(
        user_id=uid,
        role=role,
        roles=[role],
        display_name=f"TEST {role}",
        jurisdiction_id=region_id,
        is_demo=True,
    )
    return {"user_id": uid, "token": tok, "headers": {"Authorization": f"Bearer {tok}"}, "region_id": region_id}


def _submit_citizen_report(citizen: dict, region_id: str = "prayagraj") -> str:
    resp = client.post(
        "/reports",
        headers=citizen["headers"],
        json={
            "region_id": region_id,
            "lat": 25.4358,
            "lon": 81.8463,
            "hazard_type": "flooded_road",
            "water_depth_cm": 35,
            "description": "TEST workflow security report",
        },
    )
    assert resp.status_code == 200, resp.text
    return resp.json()["id"]


def test_private_events_not_broadcast_to_all_13_roles():
    for private_evt in ("workflow.transitioned", "workflow.reassigned", "report.verified", "incident.resolved", "notification.created"):
        allowed = EVENT_ROLE_MATRIX.get(private_evt, set())
        assert "citizen" not in allowed, f"{private_evt} must not allow citizen broadcast"
        assert "driver" not in allowed, f"{private_evt} must not allow driver broadcast"
    # Public hazard warnings remain separate
    for pub_evt in ("alert.created", "road.closed", "flood.prediction_updated"):
        assert pub_evt in PUBLIC_EVENTS


def test_anonymous_cannot_get_field_crew_identity():
    # Crew report without auth must be 401
    r_crew = client.post(
        "/reports/field",
        data={
            "region_id": "prayagraj",
            "report_type": "road_hazard",
            "hazard_type": "flooded_road",
            "lat": "25.4358",
            "lon": "81.8463",
            "description": "TEST anon crew attempt",
        },
    )
    assert r_crew.status_code == 401, r_crew.text

    # Citizen observation without auth must record reporter_role='citizen', never 'field_crew'
    r_cit = client.post(
        "/reports/field",
        data={
            "region_id": "prayagraj",
            "report_type": "citizen_observation",
            "hazard_type": "flooded_road",
            "lat": "25.4358",
            "lon": "81.8463",
            "description": "TEST anon citizen observation",
        },
    )
    assert r_cit.status_code == 200, r_cit.text
    rep = r_cit.json()["report"]
    assert rep["reporter_role"] == "citizen"
    assert rep["reporter_id"] == "guest-anon"


def test_workflow_init_failure_does_not_return_success():
    citizen = _make_user("cit-fail", "citizen")
    with patch("raksh_path.core.workflow_engine.initialize_report_workflow", side_effect=RuntimeError("no crew available")):
        r = client.post(
            "/reports",
            headers=citizen["headers"],
            json={
                "region_id": "prayagraj",
                "lat": 25.4358,
                "lon": 81.8463,
                "hazard_type": "waterlogging",
                "description": "TEST wf init fail",
            },
        )
    assert r.status_code == 503, r.text


def test_direct_verify_bypass_is_blocked():
    citizen = _make_user("cit-bypass", "citizen")
    dispatcher = _make_user("disp-bypass", "dispatcher", "prayagraj")
    report_id = _submit_citizen_report(citizen, "prayagraj")

    r1 = client.post(
        f"/reports/field/{report_id}/verify",
        headers=dispatcher["headers"],
        json={"status": "verified", "notes": "Attempting direct bypass"},
    )
    assert r1.status_code == 409, r1.text

    r2 = client.patch(
        f"/reports/{report_id}",
        headers=dispatcher["headers"],
        json={"status": "verified", "reason": "Attempting PATCH bypass"},
    )
    assert r2.status_code == 409, r2.text


def test_full_workflow_security_allowed_and_denied_every_stage():
    cit_owner = _make_user("cit-own", "citizen", "prayagraj")
    cit_other = _make_user("cit-oth", "citizen", "prayagraj")
    crew_other = _make_user("crew-oth", "field_crew", "prayagraj")
    crew_patna = _make_user("crew-pat", "field_crew", "patna")
    disp_pray = _make_user("disp-pry", "dispatcher", "prayagraj")
    disp_patna = _make_user("disp-pat", "dispatcher", "patna")
    cmd_pray = _make_user("cmd-pry", "commander", "prayagraj")
    dist_pray = _make_user("dst-fin", "district_officer", "prayagraj")
    admin_u = _make_user("adm-fin", "admin", "prayagraj")

    report_id = _submit_citizen_report(cit_owner, "prayagraj")

    # Find who was auto-assigned
    tl = client.get(f"/api/v1/workflow/reports/{report_id}/timeline", headers=admin_u["headers"])
    assert tl.status_code == 200, tl.text
    assigned_uid = tl.json()["assigned_to_user_id"]
    assert assigned_uid is not None

    # Create a token for the auto-assigned field_crew user
    assigned_tok, _ = create_access_token(
        user_id=assigned_uid,
        role="field_crew",
        roles=["field_crew"],
        display_name="Assigned Crew",
        jurisdiction_id="prayagraj",
        is_demo=True,
    )
    assigned_hdrs = {"Authorization": f"Bearer {assigned_tok}"}

    # Timeline visibility: other citizen denied, wrong region dispatcher denied, owner & assigned & admin allowed
    assert client.get(f"/api/v1/workflow/reports/{report_id}/timeline", headers=cit_other["headers"]).status_code == 403
    assert client.get(f"/api/v1/workflow/reports/{report_id}/timeline", headers=disp_patna["headers"]).status_code == 403
    assert client.get(f"/api/v1/workflow/reports/{report_id}/timeline", headers=cit_owner["headers"]).status_code == 200
    assert client.get(f"/api/v1/workflow/reports/{report_id}/timeline", headers=assigned_hdrs).status_code == 200

    # Queue visibility: other citizen must NOT see owner's report
    q_other = client.get("/api/v1/workflow/queue", headers=cit_other["headers"]).json()["reports"]
    assert all(r["id"] != report_id for r in q_other)

    # Skipped stage denied: citizen/dispatcher/commander cannot jump Reported -> Field verified / Approved / Resolved
    assert client.post(
        f"/api/v1/workflow/reports/{report_id}/transition",
        headers=cit_owner["headers"],
        json={"next_stage": "Assigned"},
    ).status_code == 403
    assert client.post(
        f"/api/v1/workflow/reports/{report_id}/transition",
        headers=disp_pray["headers"],
        json={"next_stage": "Dispatch verified", "note": "skip"},
    ).status_code == 403
    assert client.post(
        f"/api/v1/workflow/reports/{report_id}/transition",
        headers=assigned_hdrs,
        json={"next_stage": "Field verified", "note": "skip assign/accept/arrive"},
    ).status_code == 403

    # Wrong assignee & wrong region denied
    if crew_other["user_id"] != assigned_uid:
        assert client.post(
            f"/api/v1/workflow/reports/{report_id}/transition",
            headers=crew_other["headers"],
            json={"next_stage": "Assigned"},
        ).status_code == 403
    assert client.post(
        f"/api/v1/workflow/reports/{report_id}/transition",
        headers=crew_patna["headers"],
        json={"next_stage": "Assigned"},
    ).status_code == 403

    # Unauthorized reassignment denied; missing reason denied; wrong role target denied
    assert client.post(
        f"/api/v1/workflow/reports/{report_id}/reassign",
        headers=cit_owner["headers"],
        json={"target_user_id": crew_other["user_id"], "reason": "nope"},
    ).status_code == 403
    assert client.post(
        f"/api/v1/workflow/reports/{report_id}/reassign",
        headers=disp_pray["headers"],
        json={"target_user_id": crew_other["user_id"], "reason": ""},
    ).status_code == 422
    assert client.post(
        f"/api/v1/workflow/reports/{report_id}/reassign",
        headers=disp_pray["headers"],
        json={"target_user_id": cit_other["user_id"], "reason": "wrong role"},
    ).status_code == 403

    # Authorized reassignment succeeds & updates assignee
    r_reassign = client.post(
        f"/api/v1/workflow/reports/{report_id}/reassign",
        headers=disp_pray["headers"],
        json={"target_user_id": crew_other["user_id"], "reason": "Crew closer to sector"},
    )
    assert r_reassign.status_code == 200, r_reassign.text
    assert r_reassign.json()["new_assignee"] == crew_other["user_id"]
    crew_hdrs = crew_other["headers"]

    # Step through: Reported -> Assigned -> Accepted -> Arrived -> Field verified
    assert client.post(
        f"/api/v1/workflow/reports/{report_id}/transition",
        headers=crew_hdrs,
        json={"next_stage": "Assigned"},
    ).status_code == 200
    assert client.post(
        f"/api/v1/workflow/reports/{report_id}/transition",
        headers=crew_hdrs,
        json={"next_stage": "Accepted"},
    ).status_code == 200
    assert client.post(
        f"/api/v1/workflow/reports/{report_id}/transition",
        headers=crew_hdrs,
        json={"next_stage": "Arrived"},
    ).status_code == 200
    assert client.post(
        f"/api/v1/workflow/reports/{report_id}/transition",
        headers=crew_hdrs,
        json={"next_stage": "Field verified", "note": "Depth 35cm confirmed on site"},
    ).status_code == 200

    # Now Dispatcher verify succeeds (region mismatch still denied)
    assert client.post(
        f"/reports/field/{report_id}/verify",
        headers=disp_patna["headers"],
        json={"status": "verified", "notes": "wrong region"},
    ).status_code == 409
    assert client.post(
        f"/api/v1/workflow/reports/{report_id}/transition",
        headers=disp_pray["headers"],
        json={"next_stage": "Dispatch verified", "note": "Verified by dispatcher"},
    ).status_code == 200

    # Commander approval (dispatcher denied here)
    assert client.post(
        f"/api/v1/workflow/reports/{report_id}/transition",
        headers=disp_pray["headers"],
        json={"next_stage": "Approved", "note": "wrong role"},
    ).status_code == 403
    r_app = client.post(
        f"/api/v1/workflow/reports/{report_id}/transition",
        headers=cmd_pray["headers"],
        json={"next_stage": "Approved", "note": "Approved for field team action"},
    )
    assert r_app.status_code == 200, r_app.text

    # Field Team assigned for Work completed — find assigned team member
    ft_uid = r_app.json()["report"]["assigned_to_user_id"]
    ft_tok, _ = create_access_token(
        user_id=ft_uid,
        role="field_crew",
        roles=["field_crew"],
        display_name="Assigned Field Team",
        jurisdiction_id="prayagraj",
        is_demo=True,
    )
    ft_hdrs = {"Authorization": f"Bearer {ft_tok}"}

    # Completion WITHOUT evidence must be rejected (422)
    r_no_ev = client.post(
        f"/api/v1/workflow/reports/{report_id}/transition",
        headers=ft_hdrs,
        json={"next_stage": "Work completed", "note": "Cleared road"},
    )
    assert r_no_ev.status_code == 422, r_no_ev.text

    # Completion WITH evidence succeeds
    r_ev = client.post(
        f"/api/v1/workflow/reports/{report_id}/transition",
        headers=ft_hdrs,
        json={
            "next_stage": "Work completed",
            "note": "Cleared drainage and reopened lane",
            "evidence_ref": "uploads/photo_completion_test.png",
        },
    )
    assert r_ev.status_code == 200, r_ev.text

    # Final Authority (district_officer) only — dispatcher/commander/admin denied
    assert client.post(
        f"/api/v1/workflow/reports/{report_id}/transition",
        headers=disp_pray["headers"],
        json={"next_stage": "Resolved", "note": "wrong role"},
    ).status_code == 403
    assert client.post(
        f"/api/v1/workflow/reports/{report_id}/transition",
        headers=cmd_pray["headers"],
        json={"next_stage": "Resolved", "note": "wrong role"},
    ).status_code == 403
    assert client.post(
        f"/api/v1/workflow/reports/{report_id}/transition",
        headers=admin_u["headers"],
        json={"next_stage": "Resolved", "note": "wrong role when district_officer is Final Authority"},
    ).status_code == 403

    r_res = client.post(
        f"/api/v1/workflow/reports/{report_id}/transition",
        headers=dist_pray["headers"],
        json={"next_stage": "Resolved", "note": "Final verification passed"},
    )
    assert r_res.status_code == 200, r_res.text

    # Private resolution notification: ONLY original citizen sees it
    owner_notifs = client.get("/api/v1/notifications", headers=cit_owner["headers"]).json()["notifications"]
    other_notifs = client.get("/api/v1/notifications", headers=cit_other["headers"]).json()["notifications"]
    owner_match = [n for n in owner_notifs if n.get("target_id") == report_id and n.get("event_type") == "workflow.completed"]
    other_match = [n for n in other_notifs if n.get("target_id") == report_id]
    assert len(owner_match) == 1
    assert len(other_match) == 0

    # Other citizen cannot mark original citizen's private notification as read
    notif_id = owner_match[0]["id"]
    mark_other = client.post(f"/api/v1/notifications/{notif_id}/read", headers=cit_other["headers"])
    assert mark_other.status_code in (403, 404)


def test_final_authority_role_is_configurable(monkeypatch):
    assert get_final_authority_role() == "district_officer"
    assert "Resolved" in get_allowed_decisions("Work completed", "district_officer", "standard")
    assert get_allowed_decisions("Work completed", "admin", "standard") == []

    monkeypatch.setenv("FINAL_AUTHORITY_ROLE", "admin")
    assert get_final_authority_role() == "admin"
    assert "Resolved" in get_allowed_decisions("Work completed", "admin", "standard")
    assert get_allowed_decisions("Work completed", "district_officer", "standard") == []


def test_websocket_recipient_filtering():
    class _FakeWS:
        def __init__(self):
            self.messages = []

        async def accept(self):
            pass

        async def send_json(self, msg):
            self.messages.append(msg)

    mgr = WebSocketManager()

    async def _run():
        ws_owner = _FakeWS()
        ws_other = _FakeWS()
        ws_anon = _FakeWS()
        ws_disp_other = _FakeWS()
        ws_disp_same = _FakeWS()

        t_owner, _ = create_access_token("u-owner", "citizen", ["citizen"], "Owner", is_demo=True)
        t_other, _ = create_access_token("u-other", "citizen", ["citizen"], "Other", is_demo=True)
        t_d_oth, _ = create_access_token("u-d-pat", "dispatcher", ["dispatcher"], "Disp Patna", jurisdiction_id="patna", is_demo=True)
        t_d_sam, _ = create_access_token("u-d-pry", "dispatcher", ["dispatcher"], "Disp Prayagraj", jurisdiction_id="prayagraj", is_demo=True)

        await mgr.connect(ws_owner, token=t_owner, region_id="prayagraj")
        await mgr.connect(ws_other, token=t_other, region_id="prayagraj")
        await mgr.connect(ws_anon, token=None, region_id="prayagraj")
        await mgr.connect(ws_disp_other, token=t_d_oth, region_id="patna")
        await mgr.connect(ws_disp_same, token=t_d_sam, region_id="prayagraj")

        # Private notification ONLY to u-owner
        await mgr.broadcast(
            event_type="notification.created",
            payload={"id": "N1", "recipient_user_id": "u-owner", "title": "Resolved"},
            region_id="prayagraj",
            recipient_user_id="u-owner",
        )
        # Private workflow transition in prayagraj
        await mgr.broadcast(
            event_type="workflow.transitioned",
            payload={"report_id": "R1", "to_status": "Resolved"},
            region_id="prayagraj",
            allowed_user_ids={"u-owner"},
        )
        # Public hazard warning
        await mgr.broadcast(
            event_type="road.closed",
            payload={"reason": "Flooding"},
            region_id="prayagraj",
        )

        def _types(ws):
            return [m["event_type"] for m in ws.messages]

        assert "notification.created" in _types(ws_owner)
        assert "notification.created" not in _types(ws_other)
        assert "notification.created" not in _types(ws_anon)
        assert "notification.created" not in _types(ws_disp_same)

        assert "workflow.transitioned" in _types(ws_owner)
        assert "workflow.transitioned" in _types(ws_disp_same)
        assert "workflow.transitioned" not in _types(ws_other)
        assert "workflow.transitioned" not in _types(ws_anon)
        assert "workflow.transitioned" not in _types(ws_disp_other)

        assert "road.closed" in _types(ws_owner)
        assert "road.closed" in _types(ws_other)
        assert "road.closed" in _types(ws_anon)

    asyncio.run(_run())


def test_mountain_checkin_dedup_access_and_need_help_notifications():
    cit_a = _make_user("mtn-cit-a", "citizen", "dehradun")
    cit_b = _make_user("mtn-cit-b", "citizen", "dehradun")
    disp = _make_user("mtn-disp", "dispatcher", "dehradun")
    cmd = _make_user("mtn-cmd", "commander", "dehradun")
    disp_other_region = _make_user("mtn-disp-pat", "dispatcher", "patna")

    # Unauthenticated list denied
    assert client.get("/api/v1/mountain/checkins").status_code == 401

    # Invalid safety_status and server-only NO_RESPONSE rejected
    bad = client.post(
        "/api/v1/mountain/checkin",
        headers=cit_a["headers"],
        json={"safety_status": "MAYBE", "trail_id": "TRK-UK-VOF"},
    )
    assert bad.status_code == 422, bad.text
    no_resp = client.post(
        "/api/v1/mountain/checkin",
        headers=cit_a["headers"],
        json={"safety_status": "NO_RESPONSE", "trail_id": "TRK-UK-VOF"},
    )
    assert no_resp.status_code == 422, no_resp.text

    # SAFE check-in saved with client_event_id, note, recorded_at
    ceid_safe = f"EVT-SAFE-{uuid.uuid4().hex[:8]}"
    r1 = client.post(
        "/api/v1/mountain/checkin",
        headers=cit_a["headers"],
        json={
            "trail_id": "TRK-UK-VOF",
            "region_id": "dehradun",
            "safety_status": "SAFE",
            "note": "Reached Ghangaria safely",
            "recorded_at": "2026-12-29T10:00:00Z",
            "client_event_id": ceid_safe,
            "lat": 30.70,
            "lon": 79.59,
        },
    )
    assert r1.status_code == 200, r1.text
    c1 = r1.json()["checkin"]
    assert c1["safety_status"] == "SAFE"
    assert c1["note"] == "Reached Ghangaria safely"
    assert c1["client_event_id"] == ceid_safe
    assert c1["recorded_at"].startswith("2026-12-29T10:00:00")
    assert r1.json()["duplicate"] is False
    assert r1.json()["auto_dispatch"] is False

    # Duplicate client_event_id returns same record ONLY for the same authenticated user
    r1_dup = client.post(
        "/api/v1/mountain/checkin",
        headers=cit_a["headers"],
        json={
            "trail_id": "TRK-UK-VOF",
            "region_id": "dehradun",
            "safety_status": "SAFE",
            "note": "Retry after offline",
            "client_event_id": ceid_safe,
        },
    )
    assert r1_dup.status_code == 200, r1_dup.text
    assert r1_dup.json()["duplicate"] is True
    assert r1_dup.json()["checkin"]["id"] == c1["id"]

    # Another authenticated user reusing the SAME client_event_id MUST get a new record, never User A's
    r_b_same_ceid = client.post(
        "/api/v1/mountain/checkin",
        headers=cit_b["headers"],
        json={
            "trail_id": "TRK-UK-VOF",
            "region_id": "dehradun",
            "safety_status": "SAFE",
            "note": "Citizen B own check-in",
            "client_event_id": ceid_safe,
        },
    )
    assert r_b_same_ceid.status_code == 200, r_b_same_ceid.text
    assert r_b_same_ceid.json()["duplicate"] is False
    assert r_b_same_ceid.json()["checkin"]["id"] != c1["id"]

    # Anonymous callers reusing User A's OR another anonymous caller's client_event_id MUST NEVER receive an existing record
    r_anon_1 = client.post(
        "/api/v1/mountain/checkin",
        json={
            "trail_id": "TRK-UK-VOF",
            "region_id": "dehradun",
            "safety_status": "SAFE",
            "note": "Anon 1",
            "client_event_id": ceid_safe,
        },
    )
    assert r_anon_1.status_code == 200, r_anon_1.text
    assert r_anon_1.json()["duplicate"] is False
    assert r_anon_1.json()["checkin"]["id"] not in (c1["id"], r_b_same_ceid.json()["checkin"]["id"])

    r_anon_2 = client.post(
        "/api/v1/mountain/checkin",
        json={
            "trail_id": "TRK-UK-VOF",
            "region_id": "dehradun",
            "safety_status": "SAFE",
            "note": "Anon 2",
            "client_event_id": ceid_safe,
        },
    )
    assert r_anon_2.status_code == 200, r_anon_2.text
    assert r_anon_2.json()["duplicate"] is False
    assert r_anon_2.json()["checkin"]["id"] not in (
        c1["id"],
        r_b_same_ceid.json()["checkin"]["id"],
        r_anon_1.json()["checkin"]["id"],
    )

    # NEED_HELP immediately visible to Dispatcher & Commander (NO auto-dispatch)
    ceid_help = f"EVT-HELP-{uuid.uuid4().hex[:8]}"
    rh = client.post(
        "/api/v1/mountain/checkin",
        headers=cit_a["headers"],
        json={
            "trail_id": "TRK-UK-VOF",
            "region_id": "dehradun",
            "safety_status": "NEED_HELP",
            "note": "TEST ankle injury near Pulna",
            "recorded_at": "2026-12-29T10:30:00Z",
            "client_event_id": ceid_help,
        },
    )
    assert rh.status_code == 200, rh.text
    help_id = rh.json()["checkin"]["id"]
    assert rh.json()["auto_dispatch"] is False
    assert rh.json()["real_dispatch"] is False
    assert rh.json()["is_demo"] is True

    # Citizen A sees only own check-ins; Citizen B sees none of Citizen A's
    list_a = client.get("/api/v1/mountain/checkins", headers=cit_a["headers"]).json()["checkins"]
    list_b = client.get("/api/v1/mountain/checkins", headers=cit_b["headers"]).json()["checkins"]
    assert any(x["id"] == c1["id"] for x in list_a)
    assert any(x["id"] == help_id for x in list_a)
    assert all(x["id"] not in (c1["id"], help_id) for x in list_b)

    # Authorised responder in same region sees them; wrong region does not
    list_disp = client.get("/api/v1/mountain/checkins?safety_status=NEED_HELP", headers=disp["headers"]).json()["checkins"]
    assert any(x["id"] == help_id for x in list_disp)
    list_pat = client.get("/api/v1/mountain/checkins?region_id=dehradun", headers=disp_other_region["headers"]).json()["checkins"]
    assert list_pat == []

    # Dispatcher and Commander immediately received NEED_HELP notifications; Citizen B did not
    disp_notifs = client.get("/api/v1/notifications", headers=disp["headers"]).json()["notifications"]
    cmd_notifs = client.get("/api/v1/notifications", headers=cmd["headers"]).json()["notifications"]
    cit_b_notifs = client.get("/api/v1/notifications", headers=cit_b["headers"]).json()["notifications"]
    assert any(n.get("target_id") == help_id and n.get("event_type") == "mountain.need_help" for n in disp_notifs)
    assert any(n.get("target_id") == help_id and n.get("event_type") == "mountain.need_help" for n in cmd_notifs)
    assert all(n.get("target_id") != help_id for n in cit_b_notifs)


def test_sos_notifies_dispatcher_and_commander_without_auto_dispatch():
    disp = _make_user("sos-disp", "dispatcher", "dehradun")
    cmd = _make_user("sos-cmd", "commander", "dehradun")
    cit_other = _make_user("sos-cit-oth", "citizen", "dehradun")

    r = client.post(
        "/civilian/sos",
        json={
            "region_id": "dehradun",
            "lat": 30.3240,
            "lon": 78.0410,
            "hazard_type": "landslide",
            "description": "TEST SOS visibility check",
            "user_confirmed": True,
        },
    )
    assert r.status_code == 200, r.text
    data = r.json()
    sos_id = data["sos_id"]
    assert data["auto_dispatch"] is False
    assert data["real_dispatch"] is False
    assert data["is_demo"] is True

    disp_notifs = client.get("/api/v1/notifications", headers=disp["headers"]).json()["notifications"]
    cmd_notifs = client.get("/api/v1/notifications", headers=cmd["headers"]).json()["notifications"]
    cit_notifs = client.get("/api/v1/notifications", headers=cit_other["headers"]).json()["notifications"]
    assert any(n.get("target_id") == sos_id and n.get("event_type") == "sos.created" for n in disp_notifs)
    assert any(n.get("target_id") == sos_id and n.get("event_type") == "sos.created" for n in cmd_notifs)
    assert all(n.get("target_id") != sos_id for n in cit_notifs)


def test_corridor_geojson_features_have_ids():
    import json
    from pathlib import Path
    geo = json.loads(Path("backend/data/pilot/nh107_review.geojson").read_text(encoding="utf-8"))
    features = geo["features"]
    assert len(features) == 45
    assert all(f.get("id") and f["id"] == f["properties"]["segment_id"] for f in features)


def test_field_report_retry_atomic_rollback_and_repair_unassigned():
    from raksh_path.db.database import save_field_report, get_field_reports, get_field_report_by_id
    citizen = _make_user("cit-retry", "citizen", "prayagraj")
    _make_user("crew-retry", "field_crew", "prayagraj")
    cid = f"RETRY-503-{uuid.uuid4().hex[:8]}"

    # 1. Failed workflow init returns 503 and leaves NO orphaned report row
    before_ids = {r["id"] for r in get_field_reports(limit=500)}
    with patch("raksh_path.core.workflow_engine.initialize_report_workflow", side_effect=RuntimeError("no crew")):
        r_fail = client.post(
            "/reports",
            headers=citizen["headers"],
            json={
                "region_id": "prayagraj",
                "lat": 25.4358,
                "lon": 81.8463,
                "hazard_type": "waterlogging",
                "client_report_id": cid,
                "description": "TEST 503 rollback",
            },
        )
    assert r_fail.status_code == 503, r_fail.text
    after_ids = {r["id"] for r in get_field_reports(limit=500)}
    assert after_ids == before_ids

    # 2. Repair existing unassigned row on same-reporter replay (no duplicate)
    orphan_id = f"FREP-ORPH-{uuid.uuid4().hex[:4].upper()}"
    save_field_report({
        "id": orphan_id,
        "client_report_id": cid,
        "region_id": "prayagraj",
        "reporter_id": citizen["user_id"],
        "reporter_callsign": citizen["user_id"],
        "reporter_role": "citizen",
        "report_type": "citizen_observation",
        "hazard_type": "waterlogging",
        "lat": 25.4358,
        "lon": 81.8463,
        "vehicle_accessibility": "high_clearance_only",
        "severity": 3,
        "description": "TEST unassigned legacy row",
        "verification_status": "pending",
        "data_origin": "test",
    })
    assert get_field_report_by_id(orphan_id)["assigned_to_user_id"] is None

    r_replay = client.post(
        "/reports",
        headers=citizen["headers"],
        json={
            "region_id": "prayagraj",
            "lat": 25.4358,
            "lon": 81.8463,
            "hazard_type": "waterlogging",
            "client_report_id": cid,
            "description": "TEST retry after 503",
        },
    )
    assert r_replay.status_code == 200, r_replay.text
    assert r_replay.json()["id"] == orphan_id
    repaired = get_field_report_by_id(orphan_id)
    assert repaired["assigned_to_user_id"] is not None


def test_field_report_client_report_id_per_reporter_and_anonymous():
    cit_a = _make_user("cit-ded-a", "citizen", "prayagraj")
    cit_b = _make_user("cit-ded-b", "citizen", "prayagraj")
    _make_user("crew-ded", "field_crew", "prayagraj")
    shared_cid = f"SHARED-REP-{uuid.uuid4().hex[:8]}"

    ra = client.post(
        "/reports",
        headers=cit_a["headers"],
        json={"region_id": "prayagraj", "lat": 25.4358, "lon": 81.8463, "client_report_id": shared_cid, "description": "A"},
    )
    assert ra.status_code == 200, ra.text
    id_a = ra.json()["id"]

    # Same authenticated reporter -> same report ID
    ra_retry = client.post(
        "/reports",
        headers=cit_a["headers"],
        json={"region_id": "prayagraj", "lat": 25.4358, "lon": 81.8463, "client_report_id": shared_cid, "description": "A retry"},
    )
    assert ra_retry.status_code == 200, ra_retry.text
    assert ra_retry.json()["id"] == id_a

    # Different authenticated reporter -> NEW report ID (never receives User A's report)
    rb = client.post(
        "/reports",
        headers=cit_b["headers"],
        json={"region_id": "prayagraj", "lat": 25.4358, "lon": 81.8463, "client_report_id": shared_cid, "description": "B"},
    )
    assert rb.status_code == 200, rb.text
    assert rb.json()["id"] != id_a

    # Anonymous callers reusing the same client_report_id -> each gets a NEW report ID
    anon1 = client.post(
        "/reports",
        json={"region_id": "prayagraj", "lat": 25.4358, "lon": 81.8463, "client_report_id": shared_cid, "description": "Anon1"},
    )
    anon2 = client.post(
        "/reports",
        json={"region_id": "prayagraj", "lat": 25.4358, "lon": 81.8463, "client_report_id": shared_cid, "description": "Anon2"},
    )
    assert anon1.status_code == 200 and anon2.status_code == 200
    assert anon1.json()["id"] not in (id_a, rb.json()["id"])
    assert anon2.json()["id"] not in (id_a, rb.json()["id"], anon1.json()["id"])


def test_null_jurisdiction_staff_denied_regional_access():
    cit = _make_user("null-cit", "citizen", "prayagraj")
    crew_reg = _make_user("null-crew-reg", "field_crew", "prayagraj")
    # Non-admin staff with jurisdiction_id=None
    disp_null_tok, _ = create_access_token("disp-null-01", "dispatcher", ["dispatcher"], "No Region Disp", jurisdiction_id=None, is_demo=True)
    disp_null_hdrs = {"Authorization": f"Bearer {disp_null_tok}"}
    crew_null_tok, _ = create_access_token("crew-null-01", "field_crew", ["field_crew"], "No Region Crew", jurisdiction_id=None, is_demo=True)
    crew_null_hdrs = {"Authorization": f"Bearer {crew_null_tok}"}
    admin_null_tok, _ = create_access_token("admin-null-01", "admin", ["admin"], "Global Admin", jurisdiction_id=None, is_demo=True)
    admin_null_hdrs = {"Authorization": f"Bearer {admin_null_tok}"}

    report_id = _submit_citizen_report(cit, "prayagraj")

    # Timeline denied for non-admin NULL-region staff, allowed for global admin
    assert client.get(f"/api/v1/workflow/reports/{report_id}/timeline", headers=disp_null_hdrs).status_code == 403
    assert client.get(f"/api/v1/workflow/reports/{report_id}/timeline", headers=admin_null_hdrs).status_code == 200

    # Queue empty for non-admin NULL-region staff
    assert client.get("/api/v1/workflow/queue", headers=disp_null_hdrs).json()["reports"] == []
    assert client.get("/api/v1/workflow/queue", headers=crew_null_hdrs).json()["reports"] == []

    # Transition & reassign denied for non-admin NULL-region staff
    assert client.post(
        f"/api/v1/workflow/reports/{report_id}/transition",
        headers=crew_null_hdrs,
        json={"next_stage": "Assigned"},
    ).status_code == 403
    assert client.post(
        f"/api/v1/workflow/reports/{report_id}/reassign",
        headers=disp_null_hdrs,
        json={"target_user_id": crew_reg["user_id"], "reason": "attempt"},
    ).status_code == 403

    # Verify denied for non-admin NULL-region staff
    assert client.post(
        f"/reports/field/{report_id}/verify",
        headers=disp_null_hdrs,
        json={"status": "verified", "notes": "no region"},
    ).status_code == 409

    # Mountain check-in list empty for non-admin NULL-region responder
    client.post(
        "/api/v1/mountain/checkin",
        headers=cit["headers"],
        json={"region_id": "prayagraj", "safety_status": "SAFE", "note": "TEST region check"},
    )
    assert client.get("/api/v1/mountain/checkins", headers=disp_null_hdrs).json()["checkins"] == []

    # WebSocket denies regional workflow events to NULL-region non-global staff
    mgr = WebSocketManager()
    class _FakeWS:
        def __init__(self):
            self.messages = []
        async def accept(self): pass
        async def send_json(self, msg): self.messages.append(msg)

    async def _run():
        ws_null = _FakeWS()
        ws_admin = _FakeWS()
        await mgr.connect(ws_null, token=disp_null_tok, region_id=None)
        await mgr.connect(ws_admin, token=admin_null_tok, region_id=None)
        await mgr.broadcast("workflow.transitioned", {"report_id": report_id}, region_id="prayagraj")
        assert "workflow.transitioned" not in [m["event_type"] for m in ws_null.messages]
        assert "workflow.transitioned" in [m["event_type"] for m in ws_admin.messages]
    asyncio.run(_run())


def test_is_test_rows_excluded_from_ml_training():
    from raksh_path.core.reporting import is_training_eligible_sample
    assert is_training_eligible_sample({
        "id": "MLF-CLEAN",
        "report_id": "FREP-CLEAN",
        "label_verified": 1,
        "observed_depth_m": 0.4,
        "data_origin": "live",
        "is_test": 1,
    }) is False
    assert is_training_eligible_sample({
        "id": "MLF-REAL",
        "report_id": "FREP-REAL",
        "label_verified": 1,
        "observed_depth_m": 0.4,
        "data_origin": "live",
        "is_test": 0,
    }, report={"data_origin": "live", "reporter_id": "cit-1", "verified_by": "disp-1"}) is True


def test_nh107_rudraprayag_region_mapping_and_access():
    from pathlib import Path
    from raksh_path.regions import region_manager

    # 1. rudraprayag is registered in regions.yaml and has NO invented road graph
    assert "rudraprayag" in region_manager.regions
    assert region_manager.regions["rudraprayag"].get("routing_graph_available") is False
    assert not Path("backend/data/rudraprayag_road_graph.json").exists()

    # Setup isolated users
    cit = _make_user("nh107-cit", "citizen", "rudraprayag")
    crew_rp = _make_user("nh107-crew", "field_crew", "rudraprayag")
    disp_rp = _make_user("nh107-disp", "dispatcher", "rudraprayag")
    cmd_rp = _make_user("nh107-cmd", "commander", "rudraprayag")
    dst_rp = _make_user("nh107-dst", "district_officer", "rudraprayag")
    disp_pry = _make_user("nh107-pry-disp", "dispatcher", "prayagraj")
    disp_null_tok, _ = create_access_token("nh107-null-disp", "dispatcher", ["dispatcher"], "Null Disp", jurisdiction_id=None, is_demo=True)
    disp_null_hdrs = {"Authorization": f"Bearer {disp_null_tok}"}

    # 2. Out-of-corridor report claiming rudraprayag or nh107 MUST be rejected (422)
    out1 = client.post(
        "/reports",
        headers=cit["headers"],
        json={"region_id": "rudraprayag", "lat": 25.4358, "lon": 81.8463, "description": "Outside NH107"},
    )
    assert out1.status_code == 422, out1.text
    out2 = client.post(
        "/reports",
        headers=cit["headers"],
        json={"region_id": "nh107", "lat": 25.4358, "lon": 81.8463, "description": "Outside NH107"},
    )
    assert out2.status_code == 422, out2.text

    # 3. On-corridor report (real first coord from nh107_review.geojson) maps server-side to rudraprayag
    on_res = client.post(
        "/reports",
        headers=cit["headers"],
        json={"region_id": "nh107", "lat": 30.52783, "lon": 79.08275, "hazard_type": "landslide", "description": "TEST NH107 slide"},
    )
    assert on_res.status_code == 200, on_res.text
    rep = on_res.json()["report"]
    rep_id = rep["id"]
    assert rep["region_id"] == "rudraprayag"

    # Also maps when region_id is omitted and coordinates are inside NH107
    on_def = client.post(
        "/reports",
        headers=cit["headers"],
        json={"lat": 30.52783, "lon": 79.08275, "hazard_type": "landslide", "description": "TEST NH107 omitted region"},
    )
    assert on_def.status_code == 200, on_def.text
    assert on_def.json()["report"]["region_id"] == "rudraprayag"

    # Explicit mismatched region_id ('prayagraj') for NH107 GPS MUST return 422
    mismatch = client.post(
        "/reports",
        headers=cit["headers"],
        json={"region_id": "prayagraj", "lat": 30.52783, "lon": 79.08275, "hazard_type": "landslide", "description": "TEST mismatch"},
    )
    assert mismatch.status_code == 422, mismatch.text
    assert "not submitted" in mismatch.text.lower() and "112" in mismatch.text

    # 4. Access checks: rudraprayag staff CAN access; prayagraj & NULL staff CANNOT
    assert client.get(f"/api/v1/workflow/reports/{rep_id}/timeline", headers=disp_rp["headers"]).status_code == 200
    assert client.get(f"/api/v1/workflow/reports/{rep_id}/timeline", headers=disp_pry["headers"]).status_code == 403
    assert client.get(f"/api/v1/workflow/reports/{rep_id}/timeline", headers=disp_null_hdrs).status_code == 403

    assert client.get("/api/v1/workflow/queue", headers=disp_pry["headers"]).json()["reports"] == [] or all(
        r["id"] != rep_id for r in client.get("/api/v1/workflow/queue", headers=disp_pry["headers"]).json()["reports"]
    )
    assert client.get("/api/v1/workflow/queue", headers=disp_null_hdrs).json()["reports"] == []

    # Step through full workflow using rudraprayag staff (and verify no synthetic graph is created)
    assigned_uid = rep["assigned_to_user_id"]
    assigned_tok, _ = create_access_token(assigned_uid, "field_crew", ["field_crew"], "RP Crew", jurisdiction_id="rudraprayag", is_demo=True)
    assigned_hdrs = {"Authorization": f"Bearer {assigned_tok}"}

    for st, note in [("Assigned", ""), ("Accepted", ""), ("Arrived", ""), ("Field verified", "TEST slide confirmed")]:
        assert client.post(
            f"/api/v1/workflow/reports/{rep_id}/transition",
            headers=assigned_hdrs,
            json={"next_stage": st, "note": note},
        ).status_code == 200

    # Other-region & NULL-region dispatchers cannot verify
    assert client.post(f"/reports/field/{rep_id}/verify", headers=disp_pry["headers"], json={"status": "verified"}).status_code == 409
    assert client.post(f"/reports/field/{rep_id}/verify", headers=disp_null_hdrs, json={"status": "verified"}).status_code == 409

    # rudraprayag dispatcher verifies WITHOUT inventing a routing graph
    v_ok = client.post(f"/reports/field/{rep_id}/verify", headers=disp_rp["headers"], json={"status": "verified", "notes": "Verified on NH107"})
    assert v_ok.status_code == 200, v_ok.text
    assert v_ok.json()["graph_updated"] is False
    assert not Path("backend/data/rudraprayag_road_graph.json").exists()

    # Complete workflow through Commander -> Field Team -> District Officer
    assert client.post(f"/api/v1/workflow/reports/{rep_id}/transition", headers=disp_rp["headers"], json={"next_stage": "Dispatch verified", "note": "OK"}).status_code == 200
    r_app = client.post(f"/api/v1/workflow/reports/{rep_id}/transition", headers=cmd_rp["headers"], json={"next_stage": "Approved", "note": "OK"})
    assert r_app.status_code == 200
    ft_uid = r_app.json()["report"]["assigned_to_user_id"]
    ft_tok, _ = create_access_token(ft_uid, "field_crew", ["field_crew"], "RP Team", jurisdiction_id="rudraprayag", is_demo=True)
    assert client.post(
        f"/api/v1/workflow/reports/{rep_id}/transition",
        headers={"Authorization": f"Bearer {ft_tok}"},
        json={"next_stage": "Work completed", "note": "Debris cleared", "evidence_ref": "uploads/nh107_proof.png"},
    ).status_code == 200
    assert client.post(
        f"/api/v1/workflow/reports/{rep_id}/transition",
        headers=dst_rp["headers"],
        json={"next_stage": "Resolved", "note": "Closed by Rudraprayag District Officer"},
    ).status_code == 200


def test_regions_yaml_has_no_duplicate_keys():
    import yaml
    from pathlib import Path

    class _UniqueKeyLoader(yaml.SafeLoader):
        pass

    def _construct_mapping(loader, node, deep=False):
        mapping = {}
        for key_node, value_node in node.value:
            key = loader.construct_object(key_node, deep=deep)
            if key in mapping:
                raise AssertionError(f"Duplicate YAML key '{key}' found in regions.yaml (line {key_node.start_mark.line + 1})")
            mapping[key] = loader.construct_object(value_node, deep=deep)
        return mapping

    _UniqueKeyLoader.add_constructor(yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG, _construct_mapping)
    data = yaml.load(Path("backend/config/regions.yaml").read_text(encoding="utf-8"), Loader=_UniqueKeyLoader)
    assert "agra" in data["regions"]
    assert "rudraprayag" in data["regions"]
    assert len(data["regions"]) == 12


def test_gps_region_resolution_inside_outside_overlap_missing(monkeypatch):
    from raksh_path.core.pilot_region import resolve_report_region
    from raksh_path.regions import region_manager

    # Missing GPS on both endpoints -> 422 with clear "not submitted" + "112" message
    r_no_gps = client.post("/reports", json={"hazard_type": "waterlogging", "description": "no gps"})
    assert r_no_gps.status_code == 422
    assert "not submitted" in r_no_gps.text.lower() and "112" in r_no_gps.text

    rf_no_gps = client.post(
        "/reports/field",
        data={"report_type": "citizen_observation", "hazard_type": "waterlogging"},
    )
    assert rf_no_gps.status_code == 422
    assert "not submitted" in rf_no_gps.text.lower() and "112" in rf_no_gps.text

    # Just outside the 250 m NH107 corridor (~400 m west of 30.52783, 79.08275), no region_id -> 422
    r_near_out = client.post(
        "/reports",
        json={"lat": 30.52783, "lon": 79.07850, "hazard_type": "landslide", "description": "just outside corridor"},
    )
    assert r_near_out.status_code == 422, r_near_out.text
    assert "not submitted" in r_near_out.text.lower() and "112" in r_near_out.text

    # Inside single configured bbox ('prayagraj') with no region_id -> resolved to 'prayagraj'
    cit = _make_user("gps-cit", "citizen", "prayagraj")
    _make_user("gps-crew", "field_crew", "prayagraj")
    r_single = client.post(
        "/reports",
        headers=cit["headers"],
        json={"lat": 25.4358, "lon": 81.8463, "hazard_type": "waterlogging", "description": "single bbox"},
    )
    assert r_single.status_code == 200, r_single.text
    assert r_single.json()["report"]["region_id"] == "prayagraj"

    # Sent region_id ('lucknow') disagreeing with Prayagraj GPS -> 422
    r_mismatch = client.post(
        "/reports",
        headers=cit["headers"],
        json={"region_id": "lucknow", "lat": 25.4358, "lon": 81.8463, "hazard_type": "waterlogging"},
    )
    assert r_mismatch.status_code == 422
    assert "not submitted" in r_mismatch.text.lower() and "112" in r_mismatch.text

    # Overlapping region bboxes with omitted region_id -> 422 (ambiguous)
    fake_regions = {
        "zone_a": {"bbox": {"min_lat": 20.0, "max_lat": 21.0, "min_lon": 75.0, "max_lon": 76.0}},
        "zone_b": {"bbox": {"min_lat": 20.0, "max_lat": 21.0, "min_lon": 75.0, "max_lon": 76.0}},
    }
    with monkeypatch.context() as mp:
        mp.setattr(region_manager, "regions", fake_regions)
        with pytest.raises(ValueError) as exc_info:
            resolve_report_region(None, 20.5, 75.5)
        msg = str(exc_info.value).lower()
        assert "overlapping" in msg and "not submitted" in msg and "112" in msg

    # Authenticated retry with omitted lat/lon & region_id uses the saved report's region
    cid = f"RETRY-REG-{uuid.uuid4().hex[:8]}"
    first = client.post(
        "/reports/field",
        headers=cit["headers"],
        data={
            "report_type": "citizen_observation",
            "hazard_type": "waterlogging",
            "lat": "25.4358",
            "lon": "81.8463",
            "client_report_id": cid,
        },
    )
    assert first.status_code == 200, first.text
    first_id = first.json()["report"]["id"]
    retry = client.post(
        "/reports/field",
        headers=cit["headers"],
        data={
            "report_type": "citizen_observation",
            "hazard_type": "waterlogging",
            "client_report_id": cid,
        },
    )
    assert retry.status_code == 200, retry.text
    assert retry.json()["report"]["id"] == first_id
    assert retry.json()["report"]["region_id"] == "prayagraj"


"""
Versioned B2B RakshaPath Safety Intelligence API (/api/v1/*) & Company Endpoints.
"""
from datetime import datetime, timezone
from typing import Dict, Any, List, Optional
from fastapi import APIRouter, Depends, Header, HTTPException, Query

from raksh_path.config import DEFAULT_REGION_ID
from raksh_path.regions import region_manager
from raksh_path.db.database import get_all_incidents, save_incident
from raksh_path.core.operating_mode import mode_manager
from raksh_path.core.vehicle_profiles import vehicle_manager
from raksh_path.core.hazard_schema import normalize_hazard_record
from raksh_path.core.risk_classifier import build_risk_overlay
from raksh_path.core.security import (
    get_current_user,
    get_optional_user,
    require_roles,
    require_organization_access,
    hash_password,
    save_user_record,
    get_user_record,
    create_access_token,
)
from raksh_path.core.enterprise import (
    register_organization,
    validate_org_api_key,
    get_org_api_keys,
    revoke_api_key,
    get_company_dashboard,
    add_company_employee,
    list_company_employees,
    update_company_employee,
    remove_company_employee,
    add_company_vehicle,
    list_company_vehicles,
    update_company_vehicle,
    remove_company_vehicle,
    record_delay_evidence,
    issue_org_api_key,
)
from raksh_path.core.workflow_engine import (
    build_13_role_matrix,
    transition_report_stage,
    reassign_report,
    can_view_report_timeline,
    get_report_timeline,
    get_workflow_queue_for_role,
)
from raksh_path.db.database import (
    get_notifications_for_user,
    mark_notification_read,
    mark_all_notifications_read,
)
from raksh_path.integrations.emergency_services import emergency_services

v1_router = APIRouter(prefix="/api/v1", tags=["RakshaPath B2B & Domain v1 API"])


def _require_b2b_or_user(
    x_api_key: Optional[str] = Header(default=None),
    user: Optional[Dict[str, Any]] = Depends(get_optional_user),
) -> Dict[str, Any]:
    if x_api_key:
        key_rec = validate_org_api_key(x_api_key)
        if not key_rec:
            raise HTTPException(status_code=401, detail="Invalid or revoked X-API-Key")
        return {"auth_type": "api_key", "organization_id": key_rec["organization_id"], "scopes": key_rec["scopes"]}
    if user:
        return {"auth_type": "jwt", "organization_id": user.get("organization_id"), "role": user.get("role"), "sub": user.get("sub")}
    raise HTTPException(status_code=401, detail="Authentication required (Bearer JWT or X-API-Key)")


@v1_router.post("/routes/risk")
def v1_routes_risk(payload: Dict[str, Any], auth: Dict[str, Any] = Depends(_require_b2b_or_user)):
    region_id = payload.get("region_id") or DEFAULT_REGION_ID
    vehicle_cat = payload.get("vehicle_category") or "delivery_van"
    raw_incidents = [i for i in get_all_incidents() if i.get("region_id") == region_id]
    filtered = mode_manager.filter_records_for_mode(raw_incidents, include_synthetic_in_hybrid=True)
    overlay = build_risk_overlay(filtered, allow_synthetic=mode_manager.allows_synthetic())
    return {
        "api_version": "v1",
        "region_id": region_id,
        "vehicle_category": vehicle_cat,
        "risk_counts": overlay["counts"],
        "hazards": overlay["markers"][:25],
        "coverage_limitations": "Live official feeds (IMD/CWC/NDMA/BRO) require configured credentials.",
        "last_updated": datetime.now(timezone.utc).isoformat(),
    }


@v1_router.post("/routes/alternatives")
def v1_routes_alternatives(payload: Dict[str, Any], auth: Dict[str, Any] = Depends(_require_b2b_or_user)):
    region_id = payload.get("region_id") or DEFAULT_REGION_ID
    return {
        "api_version": "v1",
        "region_id": region_id,
        "vehicle_category": payload.get("vehicle_category") or "car",
        "alternatives": [],
        "note": "Use /api/route with origin/destination coordinates for full OSRM + hazard-weighted routing.",
        "last_updated": datetime.now(timezone.utc).isoformat(),
    }


@v1_router.post("/vehicles/accessibility")
def v1_vehicles_accessibility(payload: Dict[str, Any], auth: Dict[str, Any] = Depends(_require_b2b_or_user)):
    vehicle_cat = payload.get("vehicle_category") or "car"
    water_depth_m = float(payload.get("water_depth_m") or 0.0)
    edge_attrs = payload.get("edge_attrs") or {}
    prob, reason = vehicle_manager.calculate_passability_probability(vehicle_cat, water_depth_m, edge_attrs)
    return {
        "api_version": "v1",
        "vehicle_category": vehicle_cat,
        "passability_probability": prob,
        "accessible": prob >= 0.5 and reason is None,
        "restriction_reason": reason,
    }


@v1_router.get("/hazards/nearby")
def v1_hazards_nearby(region_id: Optional[str] = None):
    reg_id = region_id or DEFAULT_REGION_ID
    raw = [i for i in get_all_incidents() if i.get("region_id") == reg_id]
    filtered = mode_manager.filter_records_for_mode(raw, include_synthetic_in_hybrid=True)
    return {
        "api_version": "v1",
        "region_id": reg_id,
        "hazards": [normalize_hazard_record(i) for i in filtered],
    }


@v1_router.get("/roads/closures")
def v1_road_closures(region_id: Optional[str] = None):
    reg_id = region_id or DEFAULT_REGION_ID
    raw = [i for i in get_all_incidents() if i.get("region_id") == reg_id]
    filtered = mode_manager.filter_records_for_mode(raw, include_synthetic_in_hybrid=True)
    closures = [normalize_hazard_record(i) for i in filtered if normalize_hazard_record(i)["risk_category"] == "RED"]
    return {"api_version": "v1", "region_id": reg_id, "closures": closures}


@v1_router.get("/zones/risk")
def v1_zones_risk(region_id: Optional[str] = None):
    reg_id = region_id or DEFAULT_REGION_ID
    raw = [i for i in get_all_incidents() if i.get("region_id") == reg_id]
    filtered = mode_manager.filter_records_for_mode(raw, include_synthetic_in_hybrid=True)
    overlay = build_risk_overlay(filtered, allow_synthetic=mode_manager.allows_synthetic())
    zone_color = "RED" if overlay["counts"]["RED"] > 0 else "ORANGE" if overlay["counts"]["ORANGE"] > 0 else "YELLOW" if overlay["counts"]["YELLOW"] > 0 else "GREY"
    return {"api_version": "v1", "region_id": reg_id, "zone_risk_category": zone_color, "counts": overlay["counts"]}


@v1_router.get("/facilities/nearby")
def v1_facilities_nearby(region_id: Optional[str] = None):
    reg_id = region_id or DEFAULT_REGION_ID
    return {
        "api_version": "v1",
        "region_id": reg_id,
        "hospitals": emergency_services.get_hospitals_directory(reg_id),
        "shelters": emergency_services.list_shelters(reg_id),
    }


@v1_router.post("/incidents/report")
def v1_incidents_report(payload: Dict[str, Any], auth: Dict[str, Any] = Depends(_require_b2b_or_user)):
    import uuid
    inc = {
        "id": f"INC-{uuid.uuid4().hex[:8].upper()}",
        "region_id": payload.get("region_id") or DEFAULT_REGION_ID,
        "lat": float(payload.get("lat", 25.4358)),
        "lon": float(payload.get("lon", 81.8463)),
        "incident_type": payload.get("incident_type") or "waterlogging",
        "severity": int(payload.get("severity") or 2),
        "required_specialty": "general",
        "description": payload.get("description") or "B2B API incident report",
        "status": "submitted",
        "data_origin": "live",
    }
    save_incident(inc)
    return {"api_version": "v1", "incident_id": inc["id"], "status": inc.get("status", "submitted")}


@v1_router.get("/incidents/{incident_id}/status")
def v1_incident_status(incident_id: str):
    all_inc = get_all_incidents()
    match = next((i for i in all_inc if i.get("id") == incident_id), None)
    if not match:
        raise HTTPException(status_code=404, detail="Incident not found")
    return {"api_version": "v1", "incident_id": incident_id, "status": match.get("status"), "updated_at": match.get("created_at")}


@v1_router.post("/transport/route-assessment")
def v1_transport_route_assessment(payload: Dict[str, Any], auth: Dict[str, Any] = Depends(_require_b2b_or_user)):
    vehicle_cat = payload.get("vehicle_category") or "bus"
    prob, reason = vehicle_manager.calculate_passability_probability(
        vehicle_cat,
        float(payload.get("water_depth_m") or 0.0),
        payload.get("edge_attrs") or {},
    )
    return {
        "api_version": "v1",
        "vehicle_category": vehicle_cat,
        "accessible": prob >= 0.5 and reason is None,
        "passability_probability": prob,
        "restriction_reason": reason,
    }


@v1_router.get("/alerts/region")
def v1_alerts_region(region_id: Optional[str] = None):
    reg_id = region_id or DEFAULT_REGION_ID
    raw = [i for i in get_all_incidents() if i.get("region_id") == reg_id]
    filtered = mode_manager.filter_records_for_mode(raw, include_synthetic_in_hybrid=True)
    return {"api_version": "v1", "region_id": reg_id, "alerts": [normalize_hazard_record(i) for i in filtered]}


@v1_router.get("/company/dashboard")
def v1_company_dashboard(
    organization_id: Optional[str] = None,
    user: Dict[str, Any] = Depends(require_roles("company_admin", "fleet_manager", "safety_officer", "admin")),
):
    org_id = organization_id or user.get("organization_id") or "ORG-DEMO-LOGISTICS"
    require_organization_access(user, org_id)
    return get_company_dashboard(org_id)


@v1_router.post("/company/vehicles")
def v1_company_add_vehicle(
    payload: Dict[str, Any],
    user: Dict[str, Any] = Depends(require_roles("company_admin", "fleet_manager", "admin")),
):
    org_id = payload.get("organization_id") or user.get("organization_id") or "ORG-DEMO-LOGISTICS"
    require_organization_access(user, org_id)
    return {"success": True, "vehicle": add_company_vehicle(org_id, payload)}


@v1_router.post("/company/delay-evidence")
def v1_company_delay_evidence(
    payload: Dict[str, Any],
    user: Dict[str, Any] = Depends(require_roles("company_admin", "fleet_manager", "safety_officer", "admin")),
):
    org_id = payload.get("organization_id") or user.get("organization_id") or "ORG-DEMO-LOGISTICS"
    require_organization_access(user, org_id)
    return {"success": True, "evidence": record_delay_evidence(org_id, payload)}


@v1_router.post("/company/api-keys")
def v1_company_create_key(
    payload: Dict[str, Any],
    user: Dict[str, Any] = Depends(require_roles("company_admin", "admin")),
):
    org_id = payload.get("organization_id") or user.get("organization_id") or "ORG-DEMO-LOGISTICS"
    require_organization_access(user, org_id)
    return {"success": True, "key": issue_org_api_key(org_id, payload.get("label") or "default")}


@v1_router.get("/company/api-keys")
def v1_company_list_keys(
    organization_id: Optional[str] = None,
    user: Dict[str, Any] = Depends(require_roles("company_admin", "admin")),
):
    org_id = organization_id or user.get("organization_id") or "ORG-DEMO-LOGISTICS"
    require_organization_access(user, org_id)
    return {"success": True, "keys": get_org_api_keys(org_id)}


@v1_router.delete("/company/api-keys/{key_id}")
def v1_company_revoke_key(
    key_id: str,
    organization_id: Optional[str] = None,
    user: Dict[str, Any] = Depends(require_roles("company_admin", "admin")),
):
    org_id = organization_id or user.get("organization_id") or "ORG-DEMO-LOGISTICS"
    require_organization_access(user, org_id)
    if not revoke_api_key(org_id, key_id):
        raise HTTPException(status_code=404, detail="API key not found")
    return {"success": True, "revoked": True, "key_id": key_id}


@v1_router.post("/company/register", status_code=201)
def v1_company_register(payload: Dict[str, Any]):
    admin_user_id = str(payload.get("admin_user_id") or "").strip()
    admin_password = str(payload.get("admin_password") or "")
    admin_name = str(payload.get("admin_name") or admin_user_id or "Company Admin").strip()
    if not admin_user_id or len(admin_password) < 8:
        raise HTTPException(status_code=422, detail="admin_user_id and admin_password (>=8 chars) are required.")
    if get_user_record(admin_user_id):
        raise HTTPException(status_code=409, detail="admin_user_id is already taken.")
    try:
        org = register_organization(payload)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    except FileExistsError as exc:
        raise HTTPException(status_code=409, detail=str(exc))

    org_id = org["organization_id"]
    admin_rec = {
        "user_id": admin_user_id,
        "display_name": admin_name,
        "roles": ["company_admin"],
        "organization_id": org_id,
        "status": "active",
        "is_demo": False,
        "id_verification_status": "verified",
        "password_hash": hash_password(admin_password),
    }
    save_user_record(admin_rec)
    token, claims = create_access_token(
        user_id=admin_user_id,
        role="company_admin",
        roles=["company_admin"],
        display_name=admin_name,
        organization_id=org_id,
        is_demo=False,
    )
    return {
        "success": True,
        "organization": org,
        "access_token": token,
        "admin": {
            "user_id": admin_user_id,
            "role": "company_admin",
            "organization_id": org_id,
            "display_name": admin_name,
        },
    }


@v1_router.get("/company/employees")
def v1_company_list_employees(
    organization_id: Optional[str] = None,
    user: Dict[str, Any] = Depends(require_roles("company_admin", "fleet_manager", "safety_officer", "admin")),
):
    org_id = organization_id or user.get("organization_id") or "ORG-DEMO-LOGISTICS"
    require_organization_access(user, org_id)
    return {"success": True, "employees": list_company_employees(org_id)}


@v1_router.post("/company/employees", status_code=201)
def v1_company_add_employee(
    payload: Dict[str, Any],
    user: Dict[str, Any] = Depends(require_roles("company_admin", "fleet_manager", "admin")),
):
    org_id = payload.get("organization_id") or user.get("organization_id") or "ORG-DEMO-LOGISTICS"
    require_organization_access(user, org_id)
    try:
        emp = add_company_employee(org_id, payload)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    return {"success": True, "employee": emp}


@v1_router.patch("/company/employees/{employee_id}")
def v1_company_update_employee(
    employee_id: str,
    payload: Dict[str, Any],
    user: Dict[str, Any] = Depends(require_roles("company_admin", "fleet_manager", "admin")),
):
    org_id = payload.get("organization_id") or user.get("organization_id") or "ORG-DEMO-LOGISTICS"
    require_organization_access(user, org_id)
    emp = update_company_employee(org_id, employee_id, payload)
    if not emp:
        raise HTTPException(status_code=404, detail="Employee not found")
    return {"success": True, "employee": emp}


@v1_router.delete("/company/employees/{employee_id}")
def v1_company_delete_employee(
    employee_id: str,
    organization_id: Optional[str] = None,
    user: Dict[str, Any] = Depends(require_roles("company_admin", "admin")),
):
    org_id = organization_id or user.get("organization_id") or "ORG-DEMO-LOGISTICS"
    require_organization_access(user, org_id)
    if not remove_company_employee(org_id, employee_id):
        raise HTTPException(status_code=404, detail="Employee not found")
    return {"success": True, "deleted": True, "employee_id": employee_id}


@v1_router.get("/company/vehicles")
def v1_company_list_vehicles(
    organization_id: Optional[str] = None,
    user: Dict[str, Any] = Depends(require_roles("company_admin", "fleet_manager", "safety_officer", "admin")),
):
    org_id = organization_id or user.get("organization_id") or "ORG-DEMO-LOGISTICS"
    require_organization_access(user, org_id)
    return {"success": True, "vehicles": list_company_vehicles(org_id)}


@v1_router.patch("/company/vehicles/{vehicle_id}")
def v1_company_update_vehicle(
    vehicle_id: str,
    payload: Dict[str, Any],
    user: Dict[str, Any] = Depends(require_roles("company_admin", "fleet_manager", "admin")),
):
    org_id = payload.get("organization_id") or user.get("organization_id") or "ORG-DEMO-LOGISTICS"
    require_organization_access(user, org_id)
    veh = update_company_vehicle(org_id, vehicle_id, payload)
    if not veh:
        raise HTTPException(status_code=404, detail="Vehicle not found")
    return {"success": True, "vehicle": veh}


@v1_router.delete("/company/vehicles/{vehicle_id}")
def v1_company_delete_vehicle(
    vehicle_id: str,
    organization_id: Optional[str] = None,
    user: Dict[str, Any] = Depends(require_roles("company_admin", "fleet_manager", "admin")),
):
    org_id = organization_id or user.get("organization_id") or "ORG-DEMO-LOGISTICS"
    require_organization_access(user, org_id)
    if not remove_company_vehicle(org_id, vehicle_id):
        raise HTTPException(status_code=404, detail="Vehicle not found")
    return {"success": True, "deleted": True, "vehicle_id": vehicle_id}


# ----------------- 13-ROLE MATRIX, WORKFLOW ENGINE & NOTIFICATIONS -----------------

@v1_router.get("/roles/matrix")
def v1_roles_matrix():
    return build_13_role_matrix()


@v1_router.post("/workflow/reports/{report_id}/transition")
def v1_workflow_transition(
    report_id: str,
    payload: Dict[str, Any],
    user: Dict[str, Any] = Depends(get_current_user),
):
    next_stage = str(payload.get("next_stage") or payload.get("status") or "").strip()
    if not next_stage:
        raise HTTPException(status_code=422, detail="next_stage is required.")
    try:
        res = transition_report_stage(
            report_id=report_id,
            next_stage=next_stage,
            actor_id=user["sub"],
            actor_role=user["role"],
            note=payload.get("note"),
            track=payload.get("track"),
            actor_region_id=user.get("jurisdiction_id"),
            evidence_ref=payload.get("evidence_ref"),
            evidence_refs=payload.get("evidence_refs"),
        )
        return {"success": True, **res}
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc))


@v1_router.post("/workflow/reports/{report_id}/reassign")
def v1_workflow_reassign(
    report_id: str,
    payload: Dict[str, Any],
    user: Dict[str, Any] = Depends(get_current_user),
):
    target_user_id = str(payload.get("target_user_id") or "").strip()
    reason = str(payload.get("reason") or payload.get("note") or "").strip()
    if not target_user_id:
        raise HTTPException(status_code=422, detail="target_user_id is required.")
    try:
        res = reassign_report(
            report_id=report_id,
            target_user_id=target_user_id,
            actor_id=user["sub"],
            actor_role=user["role"],
            reason=reason,
            actor_region_id=user.get("jurisdiction_id"),
        )
        return {"success": True, **res}
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))


@v1_router.get("/workflow/reports/{report_id}/timeline")
def v1_workflow_timeline(
    report_id: str,
    user: Dict[str, Any] = Depends(get_current_user),
):
    from raksh_path.db.database import get_field_report_by_id
    rep = get_field_report_by_id(report_id)
    if not rep:
        raise HTTPException(status_code=404, detail=f"Report '{report_id}' not found")
    if not can_view_report_timeline(rep, user):
        raise HTTPException(status_code=403, detail="Not authorized to view this report's timeline")
    try:
        return {"success": True, **get_report_timeline(report_id, viewer_role=user.get("role"))}
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@v1_router.get("/workflow/queue")
def v1_workflow_queue(
    region_id: Optional[str] = None,
    limit: int = Query(default=100, ge=1, le=500),
    user: Dict[str, Any] = Depends(get_current_user),
):
    items = get_workflow_queue_for_role(
        user["role"],
        region_id=region_id,
        limit=limit,
        user_id=user["sub"],
        user_region_id=user.get("jurisdiction_id"),
    )
    return {"success": True, "role": user["role"], "count": len(items), "reports": items}


@v1_router.get("/notifications")
def v1_list_notifications(
    unread_only: bool = Query(default=False),
    limit: int = Query(default=50, ge=1, le=200),
    user: Dict[str, Any] = Depends(get_current_user),
):
    items = get_notifications_for_user(
        user_id=user["sub"],
        role=user["role"],
        organization_id=user.get("organization_id"),
        unread_only=unread_only,
        limit=limit,
    )
    return {"success": True, "count": len(items), "notifications": items}


@v1_router.post("/notifications/{notification_id}/read")
def v1_mark_notification_read(
    notification_id: str,
    user: Dict[str, Any] = Depends(get_current_user),
):
    updated = mark_notification_read(notification_id, user["sub"], user["role"])
    if not updated:
        raise HTTPException(status_code=404, detail="Notification not found")
    return {"success": True, "notification": updated}


@v1_router.post("/notifications/read-all")
def v1_mark_all_notifications_read(user: Dict[str, Any] = Depends(get_current_user)):
    count = mark_all_notifications_read(user["sub"], user["role"])
    return {"success": True, "marked_read": count}


@v1_router.post("/reports/verify-score")
def v1_report_verify_score(payload: Dict[str, Any]):
    from raksh_path.core.verification_and_care import evaluate_report_reliability
    return evaluate_report_reliability(payload)


@v1_router.post("/reports/{report_id}/lifecycle")
def v1_report_lifecycle(
    report_id: str,
    payload: Dict[str, Any],
    user: Dict[str, Any] = Depends(require_roles("field_crew", "dispatcher", "district_officer", "commander", "gov_admin", "admin")),
):
    from raksh_path.core.verification_and_care import transition_report_lifecycle
    try:
        return {"success": True, "lifecycle": transition_report_lifecycle(report_id, payload.get("status", "under_verification"), user["sub"], payload.get("note"))}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@v1_router.get("/hospital/{facility_id}/capacity")
def v1_get_hospital_capacity(facility_id: str):
    from raksh_path.core.verification_and_care import get_hospital_capacity
    return get_hospital_capacity(facility_id)


@v1_router.post("/hospital/{facility_id}/capacity")
def v1_update_hospital_capacity(
    facility_id: str,
    payload: Dict[str, Any],
    user: Dict[str, Any] = Depends(require_roles("hospital_operator", "hospital_admin", "admin")),
):
    from raksh_path.core.verification_and_care import update_hospital_capacity
    if user.get("facility_id") and user["facility_id"] != facility_id and user.get("role") != "admin":
        raise HTTPException(status_code=403, detail="Cannot update another hospital's capacity")
    return {"success": True, "capacity": update_hospital_capacity(facility_id, payload, user["sub"])}


@v1_router.post("/ambulance/dispatch/{request_id}/state")
def v1_ambulance_dispatch_state(
    request_id: str,
    payload: Dict[str, Any],
    user: Dict[str, Any] = Depends(require_roles("ambulance_crew", "ambulance_dispatcher", "dispatcher", "commander", "admin")),
):
    from raksh_path.core.verification_and_care import update_dispatch_coordination_state
    try:
        return {"success": True, "dispatch": update_dispatch_coordination_state(request_id, payload.get("state", "Acknowledged"), user["sub"])}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

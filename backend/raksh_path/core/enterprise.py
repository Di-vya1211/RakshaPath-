"""
Company Enterprise Module & B2B API Key Management for RakshaPath.
Fully persisted in SQLite with strict organization-level isolation so one company
never accesses another's data. Never invents savings, accidents prevented, or business metrics.
"""
import hashlib
import secrets
import uuid
from datetime import datetime, timezone
from typing import Dict, Any, List, Optional

from raksh_path.db.database import (
    upsert_organization,
    get_organization,
    increment_org_api_calls,
    upsert_org_employee,
    get_org_employees,
    get_org_employee,
    delete_org_employee,
    upsert_org_vehicle,
    get_org_vehicles,
    get_org_vehicle,
    delete_org_vehicle,
    save_org_delay_evidence,
    get_org_delay_evidence,
    save_org_api_key,
    get_org_api_key_by_hash,
    increment_api_key_usage,
    list_org_api_keys,
    revoke_org_api_key,
)

_SEEDED = False


def _ensure_demo_org_seeded() -> None:
    global _SEEDED
    if _SEEDED:
        return
    if not get_organization("ORG-DEMO-LOGISTICS"):
        upsert_organization({
            "organization_id": "ORG-DEMO-LOGISTICS",
            "name": "Demo Logistics Partner",
            "registration_number": "DEMO-REG-001",
            "contact_email": "ops@demo-logistics.example",
            "plan": "pilot",
            "vehicle_limit": 50,
            "monthly_api_quota": 50000,
            "api_calls_this_month": 0,
            "status": "active",
        })
    if not get_org_vehicle("ORG-DEMO-LOGISTICS", "VEH-001"):
        upsert_org_vehicle({
            "vehicle_id": "VEH-001",
            "organization_id": "ORG-DEMO-LOGISTICS",
            "registration": "UP-81-BT-1024",
            "category": "delivery_van",
            "assigned_driver_id": "DRV-001",
            "status": "active",
        })
    if not get_org_employee("ORG-DEMO-LOGISTICS", "DRV-001"):
        upsert_org_employee({
            "employee_id": "DRV-001",
            "organization_id": "ORG-DEMO-LOGISTICS",
            "full_name": "Authorized Driver 01",
            "role": "driver",
            "official_id": "DL-DEMO-001",
            "duty_status": "on_duty",
            "assigned_vehicle_id": "VEH-001",
            "verification_status": "verified",
        })
    _SEEDED = True


def register_organization(payload: Dict[str, Any]) -> Dict[str, Any]:
    _ensure_demo_org_seeded()
    name = str(payload.get("name") or "").strip()
    if not name or len(name) < 2:
        raise ValueError("Organization name is required (min 2 chars).")
    slug = "".join(ch if ch.isalnum() else "-" for ch in name.upper()).strip("-")[:12] or "ORG"
    org_id = payload.get("organization_id") or f"ORG-{slug}-{uuid.uuid4().hex[:6].upper()}"
    if get_organization(org_id):
        raise FileExistsError(f"Organization '{org_id}' already exists.")
    org = upsert_organization({
        "organization_id": org_id,
        "name": name,
        "registration_number": payload.get("registration_number"),
        "contact_email": payload.get("contact_email"),
        "plan": payload.get("plan") or "pilot",
        "vehicle_limit": int(payload.get("vehicle_limit") or 50),
        "monthly_api_quota": int(payload.get("monthly_api_quota") or 50000),
        "api_calls_this_month": 0,
        "status": "active",
    })
    return org


def issue_org_api_key(org_id: str, label: str = "default", scopes: Optional[List[str]] = None) -> Dict[str, Any]:
    _ensure_demo_org_seeded()
    raw_key = f"rkp_live_{secrets.token_urlsafe(24)}"
    key_hash = hashlib.sha256(raw_key.encode("utf-8")).hexdigest()
    key_id = f"KEY-{uuid.uuid4().hex[:8].upper()}"
    rec = {
        "key_id": key_id,
        "organization_id": org_id,
        "label": label,
        "scopes": scopes or ["routes:read", "hazards:read", "incidents:write"],
        "key_hash": key_hash,
        "prefix": raw_key[:14] + "...",
        "created_at": datetime.now(timezone.utc).isoformat(),
        "revoked": False,
        "usage_count": 0,
    }
    save_org_api_key(rec)
    return {**rec, "api_key_once": raw_key}


def validate_org_api_key(raw_key: str) -> Optional[Dict[str, Any]]:
    if not raw_key:
        return None
    _ensure_demo_org_seeded()
    key_hash = hashlib.sha256(raw_key.encode("utf-8")).hexdigest()
    rec = get_org_api_key_by_hash(key_hash)
    if not rec or rec.get("revoked"):
        return None
    increment_api_key_usage(key_hash)
    increment_org_api_calls(rec["organization_id"])
    rec["usage_count"] = int(rec.get("usage_count", 0)) + 1
    return rec


def get_org_api_keys(org_id: str) -> List[Dict[str, Any]]:
    _ensure_demo_org_seeded()
    return list_org_api_keys(org_id)


def revoke_api_key(org_id: str, key_id: str) -> bool:
    _ensure_demo_org_seeded()
    return revoke_org_api_key(org_id, key_id)


def get_company_dashboard(org_id: str) -> Dict[str, Any]:
    _ensure_demo_org_seeded()
    vehicles = get_org_vehicles(org_id)
    drivers = get_org_employees(org_id)
    evidence = get_org_delay_evidence(org_id)
    org = get_organization(org_id) or {"organization_id": org_id, "name": org_id, "plan": "pilot", "api_calls_this_month": 0}
    return {
        "organization": org,
        "summary": {
            "registered_vehicles": len(vehicles),
            "registered_drivers": len(drivers),
            "active_vehicles": sum(1 for v in vehicles if v.get("status") == "active"),
            "delay_evidence_records": len(evidence),
            "api_calls_this_month": org.get("api_calls_this_month", 0),
        },
        "vehicles": vehicles,
        "drivers": drivers,
        "employees": drivers,
        "delay_evidence": evidence,
    }


def add_company_employee(org_id: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    _ensure_demo_org_seeded()
    full_name = str(payload.get("full_name") or payload.get("name") or "").strip()
    if not full_name:
        raise ValueError("Employee full_name is required.")
    emp_id = payload.get("employee_id") or f"EMP-{uuid.uuid4().hex[:6].upper()}"
    return upsert_org_employee({
        "employee_id": emp_id,
        "organization_id": org_id,
        "user_id": payload.get("user_id"),
        "full_name": full_name,
        "role": payload.get("role") or "driver",
        "official_id": payload.get("official_id"),
        "duty_status": payload.get("duty_status") or "on_duty",
        "assigned_vehicle_id": payload.get("assigned_vehicle_id"),
        "verification_status": payload.get("verification_status") or "pending",
    })


def list_company_employees(org_id: str) -> List[Dict[str, Any]]:
    _ensure_demo_org_seeded()
    return get_org_employees(org_id)


def update_company_employee(org_id: str, employee_id: str, payload: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    _ensure_demo_org_seeded()
    existing = get_org_employee(org_id, employee_id)
    if not existing:
        return None
    for k in ("full_name", "role", "official_id", "duty_status", "assigned_vehicle_id", "verification_status"):
        if k in payload and payload[k] is not None:
            existing[k] = payload[k]
    if "name" in payload and payload["name"] is not None:
        existing["full_name"] = payload["name"]
    return upsert_org_employee(existing)


def remove_company_employee(org_id: str, employee_id: str) -> bool:
    _ensure_demo_org_seeded()
    return delete_org_employee(org_id, employee_id)


def add_company_vehicle(org_id: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    _ensure_demo_org_seeded()
    veh = {
        "vehicle_id": payload.get("vehicle_id") or f"VEH-{uuid.uuid4().hex[:6].upper()}",
        "organization_id": org_id,
        "registration": payload.get("registration") or "UNREGISTERED",
        "category": payload.get("category") or "delivery_van",
        "assigned_driver_id": payload.get("assigned_driver_id"),
        "status": payload.get("status") or "active",
        "last_lat": payload.get("last_lat"),
        "last_lon": payload.get("last_lon"),
        "last_gps_at": payload.get("last_gps_at"),
    }
    return upsert_org_vehicle(veh)


def list_company_vehicles(org_id: str) -> List[Dict[str, Any]]:
    _ensure_demo_org_seeded()
    return get_org_vehicles(org_id)


def update_company_vehicle(org_id: str, vehicle_id: str, payload: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    _ensure_demo_org_seeded()
    existing = get_org_vehicle(org_id, vehicle_id)
    if not existing:
        return None
    for k in ("registration", "category", "assigned_driver_id", "status", "last_lat", "last_lon", "last_gps_at"):
        if k in payload:
            existing[k] = payload[k]
    return upsert_org_vehicle(existing)


def remove_company_vehicle(org_id: str, vehicle_id: str) -> bool:
    _ensure_demo_org_seeded()
    return delete_org_vehicle(org_id, vehicle_id)


def record_delay_evidence(org_id: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    _ensure_demo_org_seeded()
    ev = {
        "evidence_id": f"DLY-{uuid.uuid4().hex[:8].upper()}",
        "organization_id": org_id,
        "journey_id": payload.get("journey_id") or f"JRN-{uuid.uuid4().hex[:6].upper()}",
        "original_eta": payload.get("original_eta"),
        "estimated_delay_min": payload.get("estimated_delay_min", 0),
        "hazard_category": payload.get("hazard_category") or "waterlogging",
        "hazard_location": payload.get("hazard_location"),
        "source": payload.get("source") or "RakshaPath Hazard Feed",
        "verification_status": payload.get("verification_status") or "reported",
        "recorded_at": datetime.now(timezone.utc).isoformat(),
    }
    return save_org_delay_evidence(ev)

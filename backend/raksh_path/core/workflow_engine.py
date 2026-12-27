"""
Interconnected 13-Role Workflow Engine, Auto-Assignment, Notifications & Status Tracking.
Matches the exact transition table in frontend/src/api/workflow.mjs.
"""
from typing import Dict, Any, List, Optional, Tuple

from raksh_path.core.security import (
    CANONICAL_13_ROLES,
    get_permissions_for_role,
    normalize_role,
    append_chained_audit,
)
from raksh_path.db.database import (
    get_all_users,
    get_field_report_by_id,
    get_field_reports,
    update_field_report_workflow,
    record_workflow_history,
    get_workflow_history,
    create_notification,
)
from raksh_path.realtime.ws_manager import ws_manager

ROLE_LABELS: Dict[str, str] = {
    "citizen": "Citizen",
    "driver": "Driver",
    "field_crew": "Field Crew",
    "dispatcher": "Dispatcher",
    "commander": "Commander",
    "admin": "Admin",
    "company_admin": "Company Admin",
    "safety_officer": "Safety Officer",
    "fleet_manager": "Fleet Manager",
    "transport_officer": "Transport Officer",
    "district_officer": "District Officer",
    "depot_manager": "Depot Manager",
    "gov_admin": "Government Admin",
}

ROLE_GROUPS: Dict[str, str] = {
    "citizen": "Public",
    "driver": "Public & Fleet",
    "field_crew": "Emergency Operations",
    "dispatcher": "Emergency Operations",
    "commander": "Emergency Operations",
    "admin": "Platform",
    "company_admin": "Company / Enterprise",
    "safety_officer": "Company / Enterprise",
    "fleet_manager": "Company / Enterprise",
    "transport_officer": "Government Transport",
    "district_officer": "Government Transport",
    "depot_manager": "Government Transport",
    "gov_admin": "Government Transport",
}

# Exact state machine matching frontend/src/api/workflow.mjs
# stage -> (owner_role, [allowed_next_stages])
WORKFLOW_STAGES: Dict[str, Tuple[str, List[str]]] = {
    "Reported": ("field_crew", ["Assigned"]),
    "Assigned": ("field_crew", ["Accepted"]),
    "Accepted": ("field_crew", ["Arrived"]),
    "Arrived": ("field_crew", ["Field verified", "Disputed"]),
    "Disputed": ("dispatcher", ["Recheck", "Rejected"]),
    "Recheck": ("field_crew", ["Field verified", "Disputed"]),
    "Field verified": ("dispatcher", ["Dispatch verified", "Recheck"]),
    "Dispatch verified": ("commander", ["Approved", "Recheck"]),
    "Approved": ("field_crew", ["Work completed"]),
    "Safety review": ("safety_officer", ["Safety cleared", "Recheck"]),
    "Safety cleared": ("fleet_manager", ["Approved"]),
    "Diversion requested": ("transport_officer", ["Proposed"]),
    "Proposed": ("district_officer", ["Authorized", "Recheck"]),
    "Authorized": ("depot_manager", ["Diverted"]),
    "Diverted": ("field_crew", ["Work completed"]),
    "Work completed": ("admin", ["Resolved", "Recheck"]),
    "Reopen service": ("gov_admin", ["Resolved", "Recheck"]),
}

NO_NOTE_REQUIRED = {"Assigned", "Accepted", "Arrived"}
VALID_TRACKS = ("standard", "fleet", "bus")


def get_allowed_decisions(stage: str, role: str, track: str = "standard") -> List[str]:
    """Returns allowed next workflow stages for a given role, stage, and track."""
    canonical = normalize_role(role)
    step = WORKFLOW_STAGES.get(stage)
    if not step:
        return []
    owner_role, options = step
    # company_admin can step in for admin at final Resolution, matching workflow.mjs
    if not (canonical == owner_role or (canonical == "company_admin" and owner_role == "admin")):
        return []

    mapped: List[str] = []
    for next_stage in options:
        if stage == "Dispatch verified" and next_stage == "Approved":
            if track == "fleet":
                mapped.append("Safety review")
            elif track == "bus":
                mapped.append("Diversion requested")
            else:
                mapped.append(next_stage)
        elif next_stage == "Work completed" and track == "bus":
            mapped.append("Reopen service")
        else:
            mapped.append(next_stage)
    return mapped


def next_owner_role(stage: str) -> Optional[str]:
    step = WORKFLOW_STAGES.get(stage)
    return step[0] if step else None


def needs_note(next_stage: str) -> bool:
    return next_stage not in NO_NOTE_REQUIRED


def auto_assign_for_role(
    target_role: Optional[str],
    region_id: Optional[str] = None,
    organization_id: Optional[str] = None,
) -> Optional[str]:
    """
    Automatically selects the best active user matching `target_role`
    (preferring same region/jurisdiction/organization and lowest open workload).
    """
    if not target_role:
        return None
    canonical = normalize_role(target_role)
    users = [u for u in get_all_users() if u.get("status") == "active"]
    candidates = [
        u for u in users
        if canonical in [normalize_role(r) for r in (u.get("roles") or [])]
    ]
    if not candidates:
        return None

    # Prefer matching scope
    scoped = [
        u for u in candidates
        if (region_id and u.get("jurisdiction_id") == region_id)
        or (organization_id and u.get("organization_id") == organization_id)
    ]
    pool = scoped or candidates

    # Count open assigned reports per user
    active_reports = get_field_reports(limit=500)
    workload: Dict[str, int] = {}
    for rep in active_reports:
        stage = rep.get("workflow_stage") or "Reported"
        if stage in ("Resolved", "Rejected"):
            continue
        uid = rep.get("assigned_to_user_id")
        if uid:
            workload[uid] = workload.get(uid, 0) + 1

    best = min(
        pool,
        key=lambda u: (
            0 if (u.get("roles") and normalize_role(u["roles"][0]) == canonical) else 1,
            workload.get(u["user_id"], 0),
            u["user_id"],
        ),
    )
    return best["user_id"]


def _stage_to_verification_status(stage: str) -> Optional[str]:
    mapping = {
        "Reported": "pending",
        "Assigned": "pending",
        "Accepted": "under_verification",
        "Arrived": "under_verification",
        "Field verified": "verified",
        "Dispatch verified": "verified",
        "Approved": "action_in_progress",
        "Safety review": "under_verification",
        "Safety cleared": "verified",
        "Diversion requested": "action_in_progress",
        "Proposed": "action_in_progress",
        "Authorized": "action_in_progress",
        "Diverted": "action_in_progress",
        "Work completed": "action_in_progress",
        "Reopen service": "action_in_progress",
        "Resolved": "resolved",
        "Rejected": "rejected",
        "Disputed": "under_verification",
        "Recheck": "under_verification",
    }
    return mapping.get(stage)


def initialize_report_workflow(
    report: Dict[str, Any],
    track: str = "standard",
) -> Dict[str, Any]:
    """Sets initial Reported stage, auto-assigns a field_crew member, logs history & notifies."""
    chosen_track = track if track in VALID_TRACKS else "standard"
    owner_role = next_owner_role("Reported") or "field_crew"
    assignee_id = auto_assign_for_role(owner_role, region_id=report.get("region_id"))

    update_field_report_workflow(
        report_id=report["id"],
        workflow_stage="Reported",
        assigned_to_user_id=assignee_id,
        assigned_to_role=owner_role,
        track=chosen_track,
    )
    record_workflow_history(
        report_id=report["id"],
        from_status=None,
        to_status="Reported",
        actor_id=report.get("reporter_id", "system"),
        actor_role=report.get("reporter_role", "citizen"),
        assigned_to_user_id=assignee_id,
        assigned_to_role=owner_role,
        note=f"Report submitted ({chosen_track} track) and auto-assigned to {ROLE_LABELS.get(owner_role, owner_role)}.",
        track=chosen_track,
    )
    notif = create_notification(
        title=f"New report assigned: {report['id']}",
        message=f"{report.get('hazard_type', 'hazard')} reported in {report.get('region_id', 'region')} — action needed by {ROLE_LABELS.get(owner_role, owner_role)}.",
        event_type="workflow.assigned",
        recipient_user_id=assignee_id,
        recipient_role=owner_role,
        region_id=report.get("region_id"),
        target_type="field_report",
        target_id=report["id"],
    )
    ws_manager.broadcast_sync(
        event_type="notification.created",
        payload=notif,
        region_id=report.get("region_id"),
    )
    return {
        "workflow_stage": "Reported",
        "track": chosen_track,
        "assigned_to_user_id": assignee_id,
        "assigned_to_role": owner_role,
    }


def transition_report_stage(
    report_id: str,
    next_stage: str,
    actor_id: str,
    actor_role: str,
    note: Optional[str] = None,
    track: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Executes a role-validated workflow transition, auto-assigns the next owner,
    writes history + audit + notification, and broadcasts over WebSockets.
    """
    report = get_field_report_by_id(report_id)
    if not report:
        raise KeyError(f"Report '{report_id}' not found")

    current_stage = report.get("workflow_stage") or "Reported"
    active_track = (track if track in VALID_TRACKS else None) or report.get("track") or "standard"
    canonical_role = normalize_role(actor_role)

    allowed = get_allowed_decisions(current_stage, canonical_role, active_track)
    if next_stage not in allowed:
        owner = next_owner_role(current_stage)
        raise PermissionError(
            f"Role '{canonical_role}' cannot move report from '{current_stage}' to '{next_stage}' "
            f"(track='{active_track}'). Expected owner role: '{owner}'. Allowed: {allowed}"
        )

    cleaned_note = (note or "").strip()
    if needs_note(next_stage) and not cleaned_note:
        raise ValueError(f"A note is required when transitioning to '{next_stage}'.")

    new_owner_role = next_owner_role(next_stage)
    new_assignee_id = auto_assign_for_role(new_owner_role, region_id=report.get("region_id")) if new_owner_role else None
    new_verif_status = _stage_to_verification_status(next_stage)

    updated = update_field_report_workflow(
        report_id=report_id,
        workflow_stage=next_stage,
        assigned_to_user_id=new_assignee_id,
        assigned_to_role=new_owner_role,
        track=active_track,
        verification_status=new_verif_status,
    )
    history_entry = record_workflow_history(
        report_id=report_id,
        from_status=current_stage,
        to_status=next_stage,
        actor_id=actor_id,
        actor_role=canonical_role,
        assigned_to_user_id=new_assignee_id,
        assigned_to_role=new_owner_role,
        note=cleaned_note or f"Moved to {next_stage}",
        track=active_track,
    )
    append_chained_audit(
        actor_id=actor_id,
        actor_role=canonical_role,
        action="workflow.transitioned",
        target_type="field_report",
        target_id=report_id,
        before_summary=current_stage,
        after_summary=next_stage,
        details={"track": active_track, "assigned_to_role": new_owner_role, "assigned_to_user_id": new_assignee_id},
    )

    # Notify next role owner (or original reporter if Resolved/Rejected)
    if new_owner_role:
        notif = create_notification(
            title=f"Report {report_id}: {next_stage}",
            message=f"Moved from {current_stage} to {next_stage} by {ROLE_LABELS.get(canonical_role, canonical_role)}. Next action: {ROLE_LABELS.get(new_owner_role, new_owner_role)}.",
            event_type="workflow.transitioned",
            recipient_user_id=new_assignee_id,
            recipient_role=new_owner_role,
            region_id=report.get("region_id"),
            target_type="field_report",
            target_id=report_id,
        )
    else:
        notif = create_notification(
            title=f"Report {report_id}: {next_stage}",
            message=f"Your report has reached final status '{next_stage}'. {cleaned_note}",
            event_type="workflow.completed",
            recipient_user_id=report.get("reporter_id"),
            recipient_role=report.get("reporter_role"),
            region_id=report.get("region_id"),
            target_type="field_report",
            target_id=report_id,
        )

    ws_manager.broadcast_sync(
        event_type="workflow.transitioned",
        payload={
            "report_id": report_id,
            "from_status": current_stage,
            "to_status": next_stage,
            "track": active_track,
            "actor_id": actor_id,
            "actor_role": canonical_role,
            "assigned_to_user_id": new_assignee_id,
            "assigned_to_role": new_owner_role,
        },
        region_id=report.get("region_id"),
    )
    ws_manager.broadcast_sync(
        event_type="notification.created",
        payload=notif,
        region_id=report.get("region_id"),
    )

    return {
        "report": updated,
        "transition": history_entry,
        "next_owner_role": new_owner_role,
        "next_owner_label": ROLE_LABELS.get(new_owner_role, "Closed") if new_owner_role else "Closed",
        "notification": notif,
    }


def get_report_timeline(report_id: str, viewer_role: Optional[str] = None) -> Dict[str, Any]:
    report = get_field_report_by_id(report_id)
    if not report:
        raise KeyError(f"Report '{report_id}' not found")
    stage = report.get("workflow_stage") or "Reported"
    track = report.get("track") or "standard"
    owner = next_owner_role(stage)
    return {
        "report_id": report_id,
        "current_stage": stage,
        "track": track,
        "assigned_to_user_id": report.get("assigned_to_user_id"),
        "assigned_to_role": report.get("assigned_to_role") or owner,
        "next_owner_role": owner,
        "next_owner_label": ROLE_LABELS.get(owner, "Closed") if owner else "Closed",
        "allowed_decisions": get_allowed_decisions(stage, viewer_role, track) if viewer_role else [],
        "history": get_workflow_history(report_id),
    }


def get_workflow_queue_for_role(role: str, region_id: Optional[str] = None, limit: int = 100) -> List[Dict[str, Any]]:
    canonical = normalize_role(role)
    reports = get_field_reports(region_id=region_id, limit=limit)
    results: List[Dict[str, Any]] = []
    for rep in reports:
        stage = rep.get("workflow_stage") or "Reported"
        track = rep.get("track") or "standard"
        # Same queue visibility rules as frontend/src/api/workflow.mjs
        if canonical == "dispatcher" and stage in ("Reported", "Assigned", "Accepted", "Arrived", "Recheck"):
            continue
        if canonical == "commander" and stage in ("Reported", "Assigned", "Accepted", "Arrived", "Recheck", "Field verified", "Disputed"):
            continue
        item = dict(rep)
        item["workflow_stage"] = stage
        item["track"] = track
        item["next_owner_role"] = next_owner_role(stage)
        item["allowed_decisions"] = get_allowed_decisions(stage, canonical, track)
        results.append(item)
    return results


def build_13_role_matrix() -> Dict[str, Any]:
    """Returns the complete interconnected map of all 13 canonical roles."""
    handoffs: Dict[str, List[Dict[str, str]]] = {r: [] for r in CANONICAL_13_ROLES}
    for stage, (owner, options) in WORKFLOW_STAGES.items():
        for opt in options:
            next_owner = next_owner_role(opt)
            if next_owner and next_owner in handoffs and owner in handoffs:
                edge = {"via_stage": f"{stage} -> {opt}", "to_role": next_owner}
                if edge not in handoffs[owner]:
                    handoffs[owner].append(edge)
        # Add track branches
        if stage == "Dispatch verified":
            handoffs[owner].append({"via_stage": "Dispatch verified -> Safety review (fleet)", "to_role": "safety_officer"})
            handoffs[owner].append({"via_stage": "Dispatch verified -> Diversion requested (bus)", "to_role": "transport_officer"})
    # Citizen/driver/company_admin initiate Reported -> field_crew
    for starter in ("citizen", "driver", "company_admin"):
        handoffs[starter].append({"via_stage": "Submit -> Reported", "to_role": "field_crew"})

    roles_list = [
        {
            "role": r,
            "label": ROLE_LABELS[r],
            "group": ROLE_GROUPS[r],
            "permissions": get_permissions_for_role(r),
            "owned_stages": [s for s, (owner, _) in WORKFLOW_STAGES.items() if owner == r],
            "handoffs": handoffs[r],
        }
        for r in CANONICAL_13_ROLES
    ]
    return {
        "total_roles": len(roles_list),
        "tracks": list(VALID_TRACKS),
        "roles": roles_list,
    }

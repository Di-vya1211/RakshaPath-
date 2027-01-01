"""
Interconnected 13-Role Workflow Engine, Auto-Assignment, Notifications & Status Tracking.
Matches the exact transition table in frontend/src/api/workflow.mjs.
"""
import os
from typing import Dict, Any, List, Optional, Tuple, Set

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

# Configurable Final Authority role (defaults to 'district_officer'; override via FINAL_AUTHORITY_ROLE env var)
FINAL_AUTHORITY_ROLE: str = normalize_role(os.environ.get("FINAL_AUTHORITY_ROLE", "district_officer")) or "district_officer"

GLOBAL_ROLES: Set[str] = {"admin", "gov_admin"}
REASSIGN_AUTHORIZED_ROLES: Set[str] = {"dispatcher", "commander", "district_officer", "admin", "gov_admin"}
STAFF_WORKFLOW_ROLES: Set[str] = {
    "field_crew", "dispatcher", "commander", "admin",
    "transport_officer", "district_officer", "depot_manager", "gov_admin",
    "company_admin", "safety_officer", "fleet_manager",
}
ASSIGNEE_ENFORCED_ROLES: Set[str] = {"field_crew"}
EVIDENCE_REQUIRED_STAGES: Set[str] = {"Work completed", "Reopen service"}


def get_final_authority_role() -> str:
    """Returns the currently configured Final Authority role (easy to change via env)."""
    return normalize_role(os.environ.get("FINAL_AUTHORITY_ROLE", FINAL_AUTHORITY_ROLE)) or "district_officer"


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
    "Work completed": (FINAL_AUTHORITY_ROLE, ["Resolved", "Recheck"]),
    "Reopen service": ("gov_admin", ["Resolved", "Recheck"]),
}

NO_NOTE_REQUIRED = {"Assigned", "Accepted", "Arrived"}
VALID_TRACKS = ("standard", "fleet", "bus")


def _stage_owner_role(stage: str) -> Optional[str]:
    if stage == "Work completed":
        return get_final_authority_role()
    step = WORKFLOW_STAGES.get(stage)
    return step[0] if step else None


def get_allowed_decisions(stage: str, role: str, track: str = "standard") -> List[str]:
    """Returns allowed next workflow stages for a given role, stage, and track."""
    canonical = normalize_role(role)
    step = WORKFLOW_STAGES.get(stage)
    if not step:
        return []
    owner_role = _stage_owner_role(stage)
    options = step[1]
    # company_admin can step in for Final Authority only on fleet track
    if not (canonical == owner_role or (canonical == "company_admin" and stage == "Work completed" and track == "fleet")):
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
    return _stage_owner_role(stage)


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
    if not assignee_id:
        raise RuntimeError(f"Workflow initialization failed: no active '{owner_role}' available to assign report {report['id']}.")

    updated = update_field_report_workflow(
        report_id=report["id"],
        workflow_stage="Reported",
        assigned_to_user_id=assignee_id,
        assigned_to_role=owner_role,
        track=chosen_track,
    )
    if not updated:
        raise RuntimeError(f"Workflow initialization failed: could not update workflow state for report {report['id']}.")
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
        recipient_role=None,
        region_id=report.get("region_id"),
        target_type="field_report",
        target_id=report["id"],
    )
    ws_manager.broadcast_sync(
        event_type="notification.created",
        payload=notif,
        region_id=report.get("region_id"),
        recipient_user_id=assignee_id,
        recipient_role=None,
    )
    return {
        "workflow_stage": "Reported",
        "track": chosen_track,
        "assigned_to_user_id": assignee_id,
        "assigned_to_role": owner_role,
    }


def _check_region_access(actor_role: str, actor_region_id: Optional[str], report_region_id: Optional[str]) -> None:
    if actor_role in GLOBAL_ROLES:
        return
    if not actor_region_id:
        raise PermissionError(
            f"Region assignment required: role '{actor_role}' with no jurisdiction_id cannot access regional reports."
        )
    if report_region_id and actor_region_id != report_region_id:
        raise PermissionError(
            f"Region mismatch: actor region '{actor_region_id}' cannot access report in region '{report_region_id}'."
        )


def _has_completion_evidence(report: Dict[str, Any], evidence_ref: Optional[str], evidence_refs: Optional[List[str]]) -> bool:
    if evidence_ref and str(evidence_ref).strip():
        return True
    if evidence_refs and any(str(e).strip() for e in evidence_refs):
        return True
    if report.get("photo_path") or report.get("voice_note_path"):
        return True
    return False


def transition_report_stage(
    report_id: str,
    next_stage: str,
    actor_id: str,
    actor_role: str,
    note: Optional[str] = None,
    track: Optional[str] = None,
    actor_region_id: Optional[str] = None,
    evidence_ref: Optional[str] = None,
    evidence_refs: Optional[List[str]] = None,
) -> Dict[str, Any]:
    """
    Executes a role-, region-, assignment-, and stage-validated workflow transition.
    Enforces no skipped stages, completion evidence before Work completed,
    Final Authority sign-off before Resolved, and private notification to original Citizen.
    """
    report = get_field_report_by_id(report_id)
    if not report:
        raise KeyError(f"Report '{report_id}' not found")

    current_stage = report.get("workflow_stage") or "Reported"
    active_track = (track if track in VALID_TRACKS else None) or report.get("track") or "standard"
    canonical_role = normalize_role(actor_role)

    _check_region_access(canonical_role, actor_region_id, report.get("region_id"))

    allowed = get_allowed_decisions(current_stage, canonical_role, active_track)
    if next_stage not in allowed:
        owner = next_owner_role(current_stage)
        raise PermissionError(
            f"Role '{canonical_role}' cannot move report from '{current_stage}' to '{next_stage}' "
            f"(track='{active_track}'). Expected owner role: '{owner}'. Allowed: {allowed}"
        )

    # Enforce assignment check for assigned field crew / field team stages
    assigned_uid = report.get("assigned_to_user_id")
    if canonical_role in ASSIGNEE_ENFORCED_ROLES and assigned_uid and assigned_uid != actor_id:
        raise PermissionError(
            f"Assignment mismatch: report '{report_id}' is assigned to '{assigned_uid}', not '{actor_id}'."
        )

    cleaned_note = (note or "").strip()
    if needs_note(next_stage) and not cleaned_note:
        raise ValueError(f"A note is required when transitioning to '{next_stage}'.")

    if next_stage in EVIDENCE_REQUIRED_STAGES and not _has_completion_evidence(report, evidence_ref, evidence_refs):
        raise ValueError(
            f"Completion evidence (evidence_ref, evidence_refs, photo_path, or voice_note_path) is required before '{next_stage}'."
        )

    new_owner_role = next_owner_role(next_stage)
    # Keep same field_crew assignee while stepping through initial Reported -> Assigned -> Accepted -> Arrived -> Recheck
    if (
        new_owner_role in ASSIGNEE_ENFORCED_ROLES
        and report.get("assigned_to_role") in ASSIGNEE_ENFORCED_ROLES
        and assigned_uid
        and current_stage in ("Reported", "Assigned", "Accepted", "Recheck")
    ):
        new_assignee_id = assigned_uid
    else:
        new_assignee_id = auto_assign_for_role(new_owner_role, region_id=report.get("region_id")) if new_owner_role else None

    if new_owner_role and not new_assignee_id:
        raise RuntimeError(f"No active '{new_owner_role}' available to assign report '{report_id}' at stage '{next_stage}'.")

    new_verif_status = _stage_to_verification_status(next_stage)

    updated = update_field_report_workflow(
        report_id=report_id,
        workflow_stage=next_stage,
        assigned_to_user_id=new_assignee_id,
        assigned_to_role=new_owner_role,
        track=active_track,
        verification_status=new_verif_status,
    )
    if not updated:
        raise RuntimeError(f"Failed to persist workflow transition for report '{report_id}'.")

    evidence_note = cleaned_note or f"Moved to {next_stage}"
    if evidence_ref:
        evidence_note = f"{evidence_note} [evidence: {evidence_ref}]"
    elif evidence_refs:
        evidence_note = f"{evidence_note} [evidence: {', '.join(str(e) for e in evidence_refs if str(e).strip())}]"

    history_entry = record_workflow_history(
        report_id=report_id,
        from_status=current_stage,
        to_status=next_stage,
        actor_id=actor_id,
        actor_role=canonical_role,
        assigned_to_user_id=new_assignee_id,
        assigned_to_role=new_owner_role,
        note=evidence_note,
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
        details={
            "track": active_track,
            "region_id": report.get("region_id"),
            "assigned_to_role": new_owner_role,
            "assigned_to_user_id": new_assignee_id,
            "evidence_ref": evidence_ref,
        },
    )

    # Notify next role owner (strictly user-targeted), OR original reporter ONLY on Resolved/Rejected
    reporter_id = report.get("reporter_id")
    if new_owner_role:
        notif = create_notification(
            title=f"Report {report_id}: {next_stage}",
            message=f"Moved from {current_stage} to {next_stage} by {ROLE_LABELS.get(canonical_role, canonical_role)}. Next action: {ROLE_LABELS.get(new_owner_role, new_owner_role)}.",
            event_type="workflow.transitioned",
            recipient_user_id=new_assignee_id,
            recipient_role=None,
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
            recipient_user_id=new_assignee_id,
            recipient_role=None,
        )
    else:
        # Private resolution notification: recipient_role=None so ONLY the original citizen receives it
        notif = create_notification(
            title=f"Report {report_id}: {next_stage}",
            message=f"Your report has reached final status '{next_stage}'. {cleaned_note}",
            event_type="workflow.completed",
            recipient_user_id=reporter_id,
            recipient_role=None,
            region_id=report.get("region_id"),
            target_type="field_report",
            target_id=report_id,
        )
        allowed_uids = {reporter_id} if reporter_id else None
        ws_manager.broadcast_sync(
            event_type="workflow.transitioned",
            payload={
                "report_id": report_id,
                "from_status": current_stage,
                "to_status": next_stage,
                "track": active_track,
                "actor_id": actor_id,
                "actor_role": canonical_role,
                "assigned_to_user_id": None,
                "assigned_to_role": None,
            },
            region_id=report.get("region_id"),
            allowed_user_ids=allowed_uids,
        )
        if reporter_id:
            ws_manager.broadcast_sync(
                event_type="notification.created",
                payload=notif,
                region_id=report.get("region_id"),
                recipient_user_id=reporter_id,
                recipient_role=None,
            )

    return {
        "report": updated,
        "transition": history_entry,
        "next_owner_role": new_owner_role,
        "next_owner_label": ROLE_LABELS.get(new_owner_role, "Closed") if new_owner_role else "Closed",
        "notification": notif,
    }


def reassign_report(
    report_id: str,
    target_user_id: str,
    actor_id: str,
    actor_role: str,
    reason: str,
    actor_region_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Authorized, audited reassignment of a report to another qualified user for the current stage."""
    canonical_actor = normalize_role(actor_role)
    if canonical_actor not in REASSIGN_AUTHORIZED_ROLES:
        raise PermissionError(
            f"Role '{canonical_actor}' is not authorized to reassign reports. Allowed: {sorted(REASSIGN_AUTHORIZED_ROLES)}"
        )

    cleaned_reason = (reason or "").strip()
    if not cleaned_reason:
        raise ValueError("A non-empty reason is required for reassignment.")

    report = get_field_report_by_id(report_id)
    if not report:
        raise KeyError(f"Report '{report_id}' not found")

    _check_region_access(canonical_actor, actor_region_id, report.get("region_id"))

    stage = report.get("workflow_stage") or "Reported"
    if stage in ("Resolved", "Rejected"):
        raise ValueError(f"Cannot reassign a closed report in stage '{stage}'.")

    required_role = next_owner_role(stage)
    target_user = next((u for u in get_all_users() if u.get("user_id") == target_user_id), None)
    if not target_user or target_user.get("status") != "active":
        raise ValueError(f"Target user '{target_user_id}' not found or inactive.")

    target_roles = [normalize_role(r) for r in (target_user.get("roles") or [])]
    if required_role and required_role not in target_roles:
        raise PermissionError(
            f"Target user '{target_user_id}' does not hold required role '{required_role}' for stage '{stage}'."
        )

    target_region = target_user.get("jurisdiction_id")
    if target_region and report.get("region_id") and target_region != report.get("region_id"):
        if required_role not in GLOBAL_ROLES:
            raise PermissionError(
                f"Target user region '{target_region}' does not match report region '{report.get('region_id')}'."
            )

    prev_assignee = report.get("assigned_to_user_id")
    updated = update_field_report_workflow(
        report_id=report_id,
        workflow_stage=stage,
        assigned_to_user_id=target_user_id,
        assigned_to_role=required_role,
        track=report.get("track") or "standard",
    )
    history_entry = record_workflow_history(
        report_id=report_id,
        from_status=stage,
        to_status=stage,
        actor_id=actor_id,
        actor_role=canonical_actor,
        assigned_to_user_id=target_user_id,
        assigned_to_role=required_role,
        note=f"Reassigned from {prev_assignee or 'unassigned'} to {target_user_id}: {cleaned_reason}",
        track=report.get("track") or "standard",
    )
    append_chained_audit(
        actor_id=actor_id,
        actor_role=canonical_actor,
        action="workflow.reassigned",
        target_type="field_report",
        target_id=report_id,
        before_summary=prev_assignee or "unassigned",
        after_summary=target_user_id,
        details={
            "stage": stage,
            "role": required_role,
            "region_id": report.get("region_id"),
            "reason": cleaned_reason,
        },
    )

    notif = create_notification(
        title=f"Report reassigned to you: {report_id}",
        message=f"Stage '{stage}' reassigned to you by {actor_id}. Reason: {cleaned_reason}",
        event_type="workflow.reassigned",
        recipient_user_id=target_user_id,
        recipient_role=None,
        region_id=report.get("region_id"),
        target_type="field_report",
        target_id=report_id,
    )
    ws_manager.broadcast_sync(
        event_type="workflow.reassigned",
        payload={"report_id": report_id, "stage": stage, "from_user_id": prev_assignee, "to_user_id": target_user_id},
        region_id=report.get("region_id"),
        recipient_user_id=target_user_id,
    )
    ws_manager.broadcast_sync(
        event_type="notification.created",
        payload=notif,
        region_id=report.get("region_id"),
        recipient_user_id=target_user_id,
        recipient_role=None,
    )
    return {
        "report": updated,
        "transition": history_entry,
        "previous_assignee": prev_assignee,
        "new_assignee": target_user_id,
        "notification": notif,
    }


def can_view_report_timeline(report: Dict[str, Any], user: Dict[str, Any]) -> bool:
    role = normalize_role(user.get("role"))
    uid = user.get("sub")
    if uid and report.get("reporter_id") == uid:
        return True
    if role in GLOBAL_ROLES:
        return True
    if uid and report.get("assigned_to_user_id") == uid:
        return True
    if role in ("dispatcher", "commander", "district_officer", "transport_officer", "depot_manager", "safety_officer", "fleet_manager", "company_admin"):
        user_region = user.get("jurisdiction_id")
        if not user_region:
            return False
        if report.get("region_id") and user_region != report.get("region_id"):
            return False
        return True
    return False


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


def get_workflow_queue_for_role(
    role: str,
    region_id: Optional[str] = None,
    limit: int = 100,
    user_id: Optional[str] = None,
    user_region_id: Optional[str] = None,
) -> List[Dict[str, Any]]:
    canonical = normalize_role(role)
    effective_region = region_id
    if canonical in STAFF_WORKFLOW_ROLES and canonical not in GLOBAL_ROLES:
        if not user_region_id:
            return []
        if region_id and region_id != user_region_id:
            return []
        effective_region = user_region_id

    reports = get_field_reports(region_id=effective_region, limit=limit)
    results: List[Dict[str, Any]] = []
    for rep in reports:
        stage = rep.get("workflow_stage") or "Reported"
        track = rep.get("track") or "standard"
        # Non-staff (citizen/driver) may only see their own reports in the workflow queue
        if canonical not in STAFF_WORKFLOW_ROLES:
            if not user_id or rep.get("reporter_id") != user_id:
                continue
        # Assigned field crew only see reports assigned to them
        if canonical == "field_crew" and user_id and rep.get("assigned_to_user_id") != user_id:
            continue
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

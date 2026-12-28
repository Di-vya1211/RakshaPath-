"""Shadow-mode rules. Supply scoped decisions from trusted server records only.
No HTTP payloads. Caller validates role, human identity and revocation at read time.
Use a complete snapshot of unresolved decisions, including expired records.
"""
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone


@dataclass(frozen=True)
class Decision:
    event_id: str
    segment_id: str
    status: str
    verified_at: datetime
    expires_at: datetime
    source: str
    operator: str


def _text(x):
    return isinstance(x, str) and bool(x.strip())


def _aware(t):
    return isinstance(t, datetime) and t.utcoffset() is not None


def assess(segment_id, decisions, *, now, max_age, authorized=None, watch=False):
    """No implicit TTL or authority. Re-evaluate for every read, never cache as access."""
    def result(reason, status="UNKNOWN", row=None):
        return dict(segment_id=segment_id, status=status, reason=reason,
                    watch=watch is True, preview_only=True, dispatch_allowed=False,
                    source=row.source if row else None,
                    verified_at=row.verified_at.isoformat() if row else None,
                    expires_at=row.expires_at.isoformat() if row else None)

    if not (_text(segment_id) and _aware(now) and isinstance(max_age, timedelta)
            and max_age > timedelta(0) and callable(authorized)):
        return result("missing_policy")
    by_id = {}
    for d in decisions:
        if not isinstance(d, Decision) or d.segment_id != segment_id:
            return result("invalid_scope")
        if not all(map(_text, (d.event_id, d.source, d.operator))) or d.status not in (
                "OPEN", "CAUTION", "CLOSED", "UNKNOWN"):
            return result("invalid_record")
        if not (_aware(d.verified_at) and _aware(d.expires_at)):
            return result("invalid_time")
        if by_id.setdefault(d.event_id, d) != d:
            return result("conflicting_id")
    if not by_id:
        return result("no_decision")
    for d in by_id.values():
        if authorized(d) is not True:
            return result("not_authorized")
        start, stop = (t.astimezone(timezone.utc) for t in (d.verified_at, d.expires_at))
        if not start <= now.astimezone(timezone.utc) < stop or stop-start > max_age:
            return result("expired_or_invalid_time")
    if len({d.status for d in by_id.values()}) != 1:
        return result("conflicting_decisions")
    row = min(by_id.values(), key=lambda d: d.expires_at.astimezone(timezone.utc))
    return result("human_decision", row.status, row)

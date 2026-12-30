"""Advisory checks for field report submissions. No decisions or database writes."""
import math
from datetime import datetime, timezone


def stamp(value):
    try:
        dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return dt.astimezone(timezone.utc) if dt.utcoffset() is not None else None
    except (ValueError, OverflowError):
        return None


def point(row):
    try:
        x, y = row["lat"], row["lon"]
        if isinstance(x, bool) or isinstance(y, bool):
            return None
        a, b = float(x), float(y)
        if -90 <= a <= 90 and -180 <= b <= 180:
            return math.radians(a), math.radians(b)
    except (TypeError, KeyError, ValueError, OverflowError):
        pass
    return None


def metres(p, q):
    a, b = p
    c, d = q
    h = math.sin((c-a)/2)**2 + math.cos(a)*math.cos(c)*math.sin((d-b)/2)**2
    return 12742000 * math.asin(math.sqrt(min(1, h)))


def identity(row):
    user = str(row.get("reporter_id") or "").strip()
    return "" if user.lower() in {"anonymous", "guest", "unknown", "none", "null"} else user


def review(current, recent, *, center=None, now=None):
    now = now or datetime.now(timezone.utc)
    ts = stamp(current.get("created_at"))
    valid = ts is not None and -600 <= (now-ts).total_seconds() <= 86400
    gps, base = point(current), point(center)
    consistent = None if not gps or not base else metres(gps, base) <= 100000
    user = identity(current)
    hazard = str(current.get("hazard_type") or "").strip().lower()
    urgent = any(k in hazard or k in str(current.get("report_type", "")).lower()
                 for k in ("sos", "accident", "injury", "rescue", "medical", "emergency"))
    repeats, others = {}, set()
    if gps and valid and user and hazard and current.get("region_id") and current.get("data_origin"):
        for row in recent:
            if any(row.get(k) != current[k] for k in ("region_id", "data_origin")):
                continue
            if row.get("verification_status") not in {"pending", "under_verification",
                    "community_confirmed", "verified", "action_in_progress"}:
                continue
            if str(row.get("hazard_type") or "").strip().lower() != hazard:
                continue
            if current.get("client_report_id") and row.get("client_report_id") == current["client_report_id"]:
                continue
            rid = row.get("id")
            if not rid or rid == current.get("id"):
                continue
            who, then, other = identity(row), stamp(row.get("created_at")), point(row)
            if not who or not then or not other:
                continue
            age = (ts-then).total_seconds()
            if not 0 <= age <= 1800 or metres(gps, other) > 250:
                continue
            if who == user:
                repeats[rid] = age
            else:
                others.add(who)
    flags = []
    if not gps:
        flags.append("missing_or_invalid_gps")
    if not valid:
        flags.append("invalid_or_outdated_time")
    if consistent is False:
        flags.append("far_from_region_center")
    if not user:
        flags.append("unknown_reporter")
    if repeats:
        flags.append("possible_repeat_or_update")
    if sum(age <= 300 for age in repeats.values()) >= 2:
        flags.append("rapid_repeat")
    action = "Field verification"
    if repeats:
        action = "Compare with earlier report"
    if not gps or not valid or consistent is False:
        action = "Check missing or inconsistent details"
    if urgent:
        action = "Urgent human review"
    return dict(location_consistent=consistent, gps_valid=bool(gps), timestamp_valid=valid,
                is_potential_duplicate=bool(repeats), nearby_confirmations=len(others),
                recommended_stage="submitted", action=action, review_flags=flags)

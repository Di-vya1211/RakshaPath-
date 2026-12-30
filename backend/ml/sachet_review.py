"""Offline review of the sample selected by ml.sachet_preview. No alert publication."""
import json
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

from ml import sachet_preview as preview

NS = "{urn:oasis:names:tc:emergency:cap:1.2}"
IST = timezone(timedelta(hours=5, minutes=30))
PILOT = re.compile(r"(?<!\w)(?:rudra\s*prayag|guptkashi|guptakashi|sonprayag|gaurikund)(?!\w)|रुद्रप्रयाग|गुप्तकाशी|सोनप्रयाग|गौरीकुंड", re.I)


def field(node, name):
    items = node.findall(NS + name)
    if len(items) > 1:
        raise ValueError("Repeated CAP field " + name)
    return (items[0].text or "").strip() if items else ""


def instant(value):
    if not re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)", value):
        raise ValueError("Missing or malformed timestamp")
    return datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(IST)


def time_review(sent, info, now):
    try:
        issued = instant(sent)
        effective = instant(field(info, "effective") or sent)
        end = instant(field(info, "expires"))
        onset = field(info, "onset")
        start = instant(onset) if onset else None
        if now.utcoffset() is None or end <= max(issued, effective) or (start and start >= end):
            raise ValueError
    except (ValueError, OverflowError):
        return {"time_window": "UNKNOWN"}
    state = ("FUTURE_ISSUE" if issued > now else "EXPIRED" if now >= end else
             "UPCOMING" if now < effective else "WITHIN_WINDOW")
    return dict(time_window=state, issued_ist=issued.isoformat(), effective_ist=effective.isoformat(),
                onset_ist=start.isoformat() if start else None, expires_ist=end.isoformat())


def reference_check(root, folder):
    """Compare direct CAP triples only. No network calls or lifecycle decisions."""
    raw = field(root, "references")
    if not raw:
        return {"state": "MISSING_REFERENCES"}
    try:
        current = instant(field(root, "sent"))
        refs = set()
        for token in raw.split():
            sender, ident, sent = token.split(",")
            stamp = instant(sent)
            if not sender or not ident or stamp >= current:
                raise ValueError
            refs.add((sender, ident, stamp))
    except (ValueError, OverflowError):
        return {"state": "CHECK_FORMAT_OR_TIME"}
    hits = {key: 0 for key in refs}
    skipped = 0
    if folder is not None:
        for path in folder.glob("*.json"):
            if not re.fullmatch(r"[0-9a-f]{64}", path.stem) or path.stem == preview.sha256(preview.RSS.encode()).hexdigest():
                continue
            try:
                if path.stat().st_size > 8 * preview.LIMIT:
                    raise ValueError
                xml = json.loads(path.read_text(encoding="utf-8"))["xml"]
                other = preview.parse(xml.encode(), "cap")
                if (field(other, "scope") != "Public" or field(other, "status") != "Actual"
                        or field(other, "msgType") not in ("Alert", "Update")):
                    continue
                key = (field(other, "sender"), field(other, "identifier"), instant(field(other, "sent")))
                if key in hits:
                    hits[key] += 1
            except (OSError, ValueError, KeyError, AttributeError, TypeError, OverflowError, preview.ET.ParseError):
                skipped += 1
    state = ("AMBIGUOUS" if max(hits.values()) > 1 else
             "NOT_ALL_IN_CACHE" if not all(hits.values()) else "DIRECT_CACHE_MATCH_ONLY")
    return dict(state=state, unique_references=len(refs), matched_once=list(hits.values()).count(1),
                unreadable_files=skipped)


def review(root, now, folder=None):
    if root.tag != NS + "alert":
        raise ValueError("Expected CAP 1.2")
    kind = field(root, "msgType")
    result = dict(status=field(root, "status"), scope=field(root, "scope"), message_type=kind,
                  nh107="UNKNOWN", dispatch_allowed=False, verified=False, blocks=[])
    if result["scope"] != "Public" or result["status"] != "Actual":
        return dict(result, reason="NON_PUBLIC_OR_NON_ACTUAL")
    if kind not in ("Alert", "Update", "Cancel"):
        return dict(result, reason="UNSUPPORTED")
    if not field(root, "identifier") or not field(root, "sender"):
        return dict(result, reason="MISSING_METADATA")
    if kind in ("Update", "Cancel"):
        result["reference_check"] = reference_check(root, folder)
        result["reason"] = "REFERENCE_REVIEW_REQUIRED"
        if kind == "Cancel":
            return result
        result["update_preview_only"] = info_rows(root, now)
        return result
    result["blocks"] = info_rows(root, now)
    return dict(result, reason="SINGLE_SAMPLE_ONLY" if result["blocks"] else "NO_INFO")


def info_rows(root, now):
    rows = []
    for info in root.findall(NS + "info"):
        row = {k: field(info, k)[:140] for k in ("language", "event", "severity", "urgency", "certainty")}
        row.update(time_review(field(root, "sent"), info, now))
        areas = info.findall(NS + "area")
        names = [field(a, "areaDesc") for a in areas]
        row["area_descriptions"] = [s[:240] for s in names[:4]]
        row["area_count"] = len(areas)
        row["pilot_text_hint"] = any(PILOT.search(s) for s in names)
        row["location_fields"] = [k for k in ("polygon", "circle", "geocode")
                                  if any(a.find(NS + k) is not None for a in areas)]
        rows.append(row)
    return rows


def cached(folder, url, kind):
    path = folder / (preview.sha256(url.encode()).hexdigest() + ".json")
    data = json.loads(path.read_text(encoding="utf-8"))
    return preview.parse(data["xml"].encode(), kind)


def sample(folder):
    links = preview.candidates(cached(folder, preview.RSS, "rss"))
    if not links:
        raise ValueError("No CAP links in cached listing")
    return cached(folder, max(links, key=links.get), "cap")


if __name__ == "__main__":
    try:
        folder = Path.home() / "RakshaPath-Pilot" / "sachet-preview"
        root = sample(folder)
        now = datetime.now(IST)
        print("Cached sample only | checked IST", now.isoformat())
        text = json.dumps(review(root, now, folder), ensure_ascii=False, indent=2)
        print(text.encode(sys.stdout.encoding or "utf-8", "backslashreplace").decode(sys.stdout.encoding or "utf-8"))
    except FileNotFoundError:
        raise SystemExit("Sample cache missing. Run python -m ml.sachet_preview once.")
    except (OSError, KeyError, TypeError, AttributeError, ValueError, preview.ET.ParseError) as exc:
        raise SystemExit("Review unavailable: " + type(exc).__name__)

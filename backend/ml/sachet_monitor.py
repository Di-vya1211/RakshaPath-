"""Bounded, local Sachet sampling for review. No API, road or dispatch writes."""
import argparse
import json
import os
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path

import httpx

from ml import sachet_preview as feed
from ml import sachet_review as cap

FAILURES = (OSError, ValueError, OverflowError, KeyError, TypeError, AttributeError,
            RecursionError, feed.ET.ParseError, httpx.HTTPError)


def write(path, value):
    with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False, encoding="utf-8") as f:
        json.dump(value, f, indent=2)
    os.replace(f.name, path)


def summarize(roots, now):
    rows, seen, conflicts, referenced = [], {}, set(), set()
    for root in roots:
        if cap.field(root, "status") != "Actual" or cap.field(root, "scope") != "Public":
            continue
        key = (cap.field(root, "sender"), cap.field(root, "identifier"), cap.instant(cap.field(root, "sent")))
        if not all(key):
            raise ValueError("missing identity")
        raw = feed.ET.tostring(root)
        if key in seen:
            if seen[key] != raw:
                raise ValueError("inconsistent CAP identity")
            continue
        seen[key] = raw
        msg = cap.field(root, "msgType")
        if msg not in ("Alert", "Update", "Cancel"):
            continue
        if msg in ("Update", "Cancel"):
            for text in cap.field(root, "references").split():
                try:
                    sender, identifier, sent = text.split(",")
                    prior = (sender, identifier, cap.instant(sent))
                    if prior[2] < key[2]:
                        referenced.add(prior)
                    else:
                        conflicts.add(key)
                except (ValueError, OverflowError):
                    conflicts.add(key)
        infos = [] if msg == "Cancel" else cap.info_rows(root, now)
        rows.append((key, dict(message_type=msg, sent_ist=key[2].isoformat(),
                               time_at_check=sorted({i["time_window"] for i in infos}),
                               area_text_hint=any(i["pilot_text_hint"] for i in infos),
                               events=[i["event"] for i in infos[:4]],
                               requires_reference_review=msg != "Alert")))
    for key, row in rows:
        row["referenced_in_batch"] = key in referenced
        row["reference_format_or_time_issue"] = key in conflicts
    return [row for _, row in rows]


def refresh(client, folder, limit=5, pause=time.sleep):
    folder.mkdir(parents=True, exist_ok=True)
    result = dict(preview_only=True, verified=False, dispatch_allowed=False, nh107="UNKNOWN",
                  active_alerts=None, requested=0, received=0, coverage="bounded_sample")
    try:
        links = feed.candidates(feed.fetch(client, folder, feed.RSS))
        if not links:
            raise ValueError("No CAP links")
        ordered = sorted(links, key=links.get, reverse=True)
        selected = ordered[:limit]
        result.update(listed=len(links), selected=len(selected), text_hints=sum(links.values()))
        roots = []
        for url in selected:
            pause(1)
            result["requested"] += 1
            roots.append(feed.fetch(client, folder, url))
            result["received"] += 1
        now = datetime.now(timezone.utc)
        rows = summarize(roots, now)
        result.update(state="review_only", checked_at=now.isoformat(), public_records=len(rows))
        write(folder / "last_sample.json", dict(result, samples=rows))
    except FAILURES as exc:
        result.update(state="unavailable", error=type(exc).__name__,
                      checked_at=datetime.now(timezone.utc).isoformat())
    write(folder / "last_attempt.json", result)
    return result


def show(folder):
    path = folder / "last_attempt.json"
    if not path.exists():
        print("No local check yet")
        return
    attempt = json.loads(path.read_text(encoding="utf-8"))
    if attempt["state"] == "review_only":
        sample = json.loads((folder / "last_sample.json").read_text(encoding="utf-8"))
        if sample["checked_at"] == attempt["checked_at"]:
            attempt = sample
    print("Historical check only. No current alert assessment.")
    print(json.dumps(attempt, indent=2))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--status", action="store_true")
    mode.add_argument("--every-minutes", type=int, choices=(60, 120, 180))
    parser.add_argument("--limit", type=int, choices=range(1, 11), default=5)
    args = parser.parse_args()
    folder = Path.home() / "RakshaPath-Pilot" / "sachet-monitor"
    if args.status:
        show(folder)
        return
    with httpx.Client(timeout=20) as client:
        while True:
            result = refresh(client, folder, args.limit)
            show(folder)
            if result["state"] != "review_only":
                raise SystemExit("Refresh stopped. Inspect last_attempt.json before retrying.")
            if not args.every_minutes:
                break
            time.sleep(args.every_minutes * 60)


if __name__ == "__main__":
    main()

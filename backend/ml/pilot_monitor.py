"""Local NH107 refresh worker. One instance per folder. No notifications or dispatch."""
import argparse
import json
import math
import os
import tempfile
import time
from datetime import datetime, timezone, timedelta
from email.utils import parsedate_to_datetime
from threading import Lock
from http.client import HTTPException
from pathlib import Path
from urllib.error import HTTPError

from ml.pilot_context import fetch, snapshot

FIELDS = ("precipitation_mm", "snowfall_cm", "peak_gust_kmh")
STATE = "monitor_state.json"


def utc():
    return datetime.now(timezone.utc)


def atomic(path, data):
    path = Path(path)
    tmp = tempfile.NamedTemporaryFile(dir=path.parent, delete=False, mode="w", encoding="utf-8")
    try:
        with tmp:
            json.dump(data, tmp, allow_nan=False)
        os.replace(tmp.name, path)
    finally:
        Path(tmp.name).unlink(missing_ok=True)


def retry(url, params, get=fetch, sleep=time.sleep):
    try:
        return get(url, params)
    except HTTPError as err:
        if err.code not in (502, 503, 504):
            raise
    except (OSError, HTTPException):
        pass
    sleep(2)
    return get(url, params)


def check_rules(rules):
    if not isinstance(rules, dict) or any(
        k not in FIELDS or type(v) not in (float, int) or not math.isfinite(v) or v <= 0
        for k, v in rules.items()
    ):
        raise ValueError("Rules must be positive numeric limits for " + ", ".join(FIELDS))
    return rules


def flags(rows, rules):
    check_rules(rules)
    return sorted([r["segment_id"], k] for r in rows for k, v in rules.items()
                  if r["weather"]["status"] == "available" and r["weather"][k] >= v)


def previous(root):
    path = root / STATE
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}


def window_state(state, now):
    if not state.get("last_success_utc"):
        return "no_snapshot"
    if now >= datetime.fromisoformat(state["end_ist"]):
        return "expired"
    if now < datetime.fromisoformat(state["start_ist"]):
        return "upcoming"
    return "in_window"


def cooldown(state):
    if state.get("retry_after_utc"):
        return datetime.fromisoformat(state["retry_after_utc"])
    if "HTTP 429" in state.get("reasons", []) and state.get("attempt_utc"):
        return datetime.fromisoformat(state["attempt_utc"]) + timedelta(hours=1)
    if state.get("result") == "published" and state.get("last_success_utc"):
        return min(datetime.fromisoformat(state["last_success_utc"]) + timedelta(hours=1),
                   datetime.fromisoformat(state["end_ist"]))
    return None


class Gate:
    """Serialize batches so no pending request goes out after a rate limit."""
    def __init__(self, clock, request=retry):
        self.lock = Lock()
        self.clock, self.request = clock, request
        self.until = None

    def __call__(self, url, params):
        with self.lock:
            if self.until:
                raise HTTPError(url, 429, "Worker paused", {}, None)
            try:
                return self.request(url, params)
            except HTTPError as err:
                if err.code == 429:
                    now = self.clock()
                    self.until = now + timedelta(hours=1)
                    value = str((err.headers or {}).get("Retry-After", "")).strip()
                    try:
                        when = (now + timedelta(seconds=int(value)) if value.isdigit()
                                else parsedate_to_datetime(value))
                        self.until = max(self.until, when)
                    except (TypeError, ValueError, OverflowError):
                        pass
                raise


def scheduled(root, rules, clock=utc, run=None):
    state = previous(root)
    until = cooldown(state)
    if until and clock() < until:
        print("No network request. Next eligible UTC:", until.isoformat(), flush=True)
        return state
    return (run or refresh)(root, rules, clock=clock)


def refresh(root, rules, collect=snapshot, clock=utc):
    check_rules(rules)
    old = previous(root)
    start = clock()
    layer = json.loads((root / "nh107_review.geojson").read_text(encoding="utf-8"))
    gate = Gate(clock)
    doc = collect(layer, start, get=gate)
    now = clock()
    rows = doc["segments"]
    counts = {k: sum(r[k]["status"] == "available" for r in rows) for k in ("weather", "terrain")}
    reasons = sorted({s.get("reason", "unavailable") for r in rows for s in
                      (r["weather"], r["terrain"]) if s["status"] != "available"})
    if now >= datetime.fromisoformat(doc["end_ist"]):
        reasons.append("expired")
    if not rows or min(counts.values()) != len(rows):
        reasons.append("incomplete")
    state = dict(old)
    new_flags = []
    if not reasons:
        name = now.strftime("nh107_context_%Y%m%dT%H%M%S%fZ.json")
        hits = flags(rows, rules)
        prior = old.get("flags", []) if (old.get("rules") == rules and
                 window_state(old, now) in ("upcoming", "in_window")) else []
        new_flags = [h for h in hits if h not in prior]
        atomic(root / name, doc)
        state.update(last_success_utc=now.isoformat(), snapshot=name, rules=rules,
                     flags=hits, start_ist=doc["start_ist"], end_ist=doc["end_ist"])
    event = dict(attempt_utc=now.isoformat(), result="retained" if reasons else "published",
                 samples=len(rows), counts=counts, reasons=reasons, new_flags=new_flags,
                 configured_rules=rules, preview_only=True)
    event["retry_after_utc"] = gate.until.isoformat() if gate.until else None
    state.update(event)
    atomic(root / STATE, state)
    with (root / "monitor_history.jsonl").open("a", encoding="utf-8") as f:
        f.write(json.dumps(event) + "\n")
    return state


def report(state, now):
    phase = window_state(state, now)
    print("Last attempt:", state.get("result", "none"), state.get("counts", {}),
          state.get("reasons", []))
    print("Last worker success UTC:", state.get("last_success_utc", "none"))
    print("Forecast:", phase, state.get("start_ist", ""), state.get("end_ist", ""))
    if phase in ("upcoming", "in_window") and state.get("result") == "published":
        if state.get("rules"):
            print("Internal review flags:", len(state["flags"]), "new on last refresh:", len(state["new_flags"]))
        else:
            print("Review thresholds disabled")
    else:
        print("No current review evaluation")
    print("Preview only | no road decisions or dispatch", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--status", action="store_true")
    group.add_argument("--every-minutes", type=int, help="Repeat after each cycle, minimum 60")
    parser.add_argument("--rules", type=Path, help="Optional internal review limits in JSON")
    args = parser.parse_args()
    if args.every_minutes is not None and args.every_minutes < 60:
        parser.error("Use 60 or more minutes for this local worker")
    if args.status:
        report(previous(args.folder), utc())
        return
    rules = check_rules(json.loads(args.rules.read_text(encoding="utf-8-sig")) if args.rules else {})
    while True:
        state = scheduled(args.folder, rules)
        report(state, utc())
        if not args.every_minutes:
            if state["result"] != "published":
                raise SystemExit(1)
            return
        until = cooldown(state)
        anchor = datetime.fromisoformat(state["attempt_utc"])
        wake = anchor + timedelta(minutes=args.every_minutes)
        if until:
            wake = max(wake, until)
        print("Next check UTC:", wake.isoformat(), flush=True)
        time.sleep(max(1, (wake - utc()).total_seconds()))


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("Monitor stopped")

"""Single-instance supervisor for the NH107 pilot_monitor worker.

Features:
- Advisory file lock (.monitor.lock) so only one instance runs per folder.
- Auto-restart on crash/kill with exponential backoff (reset after healthy run).
- Preserves pilot_monitor.py's 60-minute rate limit via monitor_state.json.
- Snapshot retention (never deletes nh107_review.geojson, monitor_state.json,
  the snapshot named in monitor_state.json, or the 2 newest snapshots).
- Log rotation for monitor_history.jsonl (5 MB max, 2 backups).
- Disk usage logging for the mounted volume.
"""
import argparse
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

SNAPSHOT_RE = re.compile(r"^nh107_context_\d{8}T\d{12}Z\.json$")
PROTECTED_FILES = {"nh107_review.geojson", "monitor_state.json", ".monitor.lock"}


def _acquire_lock(lock_path: Path):
    fh = open(lock_path, "a+", encoding="utf-8")
    try:
        import fcntl
        fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except ImportError:
        try:
            import msvcrt
            msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError:
            fh.close()
            return None
    except BlockingIOError:
        fh.close()
        return None
    fh.seek(0)
    fh.truncate()
    fh.write(str(os.getpid()))
    fh.flush()
    return fh


def _read_current_snapshot_name(root: Path) -> Optional[str]:
    state_path = root / "monitor_state.json"
    if not state_path.exists():
        return None
    try:
        state = json.loads(state_path.read_text(encoding="utf-8"))
        name = state.get("snapshot")
        return str(name) if name else None
    except Exception:
        return None


def prune_snapshots(root: Path, keep_count: int = 48) -> Dict[str, Any]:
    """Deletes old nh107_context_*.json snapshots while protecting geometry & current/last-good."""
    keep_min = max(2, int(keep_count))
    protected = set(PROTECTED_FILES)
    active_snap = _read_current_snapshot_name(root)
    if active_snap:
        protected.add(active_snap)

    snaps = sorted(
        (p for p in root.iterdir() if p.is_file() and SNAPSHOT_RE.match(p.name)),
        key=lambda p: p.name,
        reverse=True,
    )
    # Always protect the 2 newest snapshots in addition to monitor_state.json["snapshot"]
    for p in snaps[:2]:
        protected.add(p.name)

    deleted: List[str] = []
    freed_bytes = 0
    for p in snaps[keep_min:]:
        if p.name in protected:
            continue
        try:
            sz = p.stat().st_size
            p.unlink()
            deleted.append(p.name)
            freed_bytes += sz
        except OSError:
            pass
    return {"kept": len(snaps) - len(deleted), "deleted": len(deleted), "freed_bytes": freed_bytes, "protected_snapshot": active_snap}


def rotate_log(root: Path, filename: str = "monitor_history.jsonl", max_bytes: int = 5 * 1024 * 1024, backups: int = 2) -> bool:
    """Rotates monitor_history.jsonl when size exceeds max_bytes."""
    log_path = root / filename
    if not log_path.exists() or log_path.stat().st_size <= max_bytes:
        return False
    for idx in range(backups, 0, -1):
        src = root / (filename if idx == 1 else f"{filename}.{idx - 1}")
        dst = root / f"{filename}.{idx}"
        if src.exists():
            os.replace(src, dst)
    log_path.touch()
    return True


def disk_usage_report(root: Path) -> Dict[str, Any]:
    files = [p for p in root.iterdir() if p.is_file()]
    used_bytes = sum(p.stat().st_size for p in files)
    du = shutil.disk_usage(root)
    return {
        "path": str(root),
        "file_count": len(files),
        "dir_used_bytes": used_bytes,
        "fs_total_bytes": du.total,
        "fs_used_bytes": du.used,
        "fs_free_bytes": du.free,
    }


def maintain_volume(root: Path, keep_snapshots: int = 48, max_log_bytes: int = 5 * 1024 * 1024) -> Dict[str, Any]:
    pruned = prune_snapshots(root, keep_count=keep_snapshots)
    rotated = rotate_log(root, max_bytes=max_log_bytes)
    usage = disk_usage_report(root)
    print(
        f"[pilot_supervisor] maintenance: kept={pruned['kept']} deleted={pruned['deleted']} "
        f"protected={pruned['protected_snapshot']} log_rotated={rotated} "
        f"dir_bytes={usage['dir_used_bytes']} fs_free_mb={usage['fs_free_bytes'] // (1024 * 1024)} "
        f"fs_total_mb={usage['fs_total_bytes'] // (1024 * 1024)}",
        flush=True,
    )
    return {"pruned": pruned, "rotated": rotated, "usage": usage}


def run_supervisor(
    root: Path,
    every_minutes: int = 60,
    keep_snapshots: int = 48,
    max_log_bytes: int = 5 * 1024 * 1024,
    initial_backoff: float = 10.0,
    max_backoff: float = 300.0,
    healthy_reset_sec: float = 60.0,
    child_cmd: Optional[List[str]] = None,
    max_restarts: Optional[int] = None,
) -> int:
    root.mkdir(parents=True, exist_ok=True)
    lock_fh = _acquire_lock(root / ".monitor.lock")
    if lock_fh is None:
        print("[pilot_supervisor] Lock already held; skipping duplicate worker.", flush=True)
        return 0

    stop = False
    active_proc: Optional[subprocess.Popen] = None

    def _handle_signal(signum, _frame):
        nonlocal stop
        stop = True
        print(f"[pilot_supervisor] Received signal {signum}; shutting down.", flush=True)
        if active_proc and active_proc.poll() is None:
            active_proc.terminate()

    signal.signal(signal.SIGTERM, _handle_signal)
    signal.signal(signal.SIGINT, _handle_signal)

    cmd = child_cmd or [sys.executable, "-m", "ml.pilot_monitor", str(root), "--every-minutes", str(every_minutes)]
    backoff = initial_backoff
    restarts = 0
    try:
        while not stop:
            maintain_volume(root, keep_snapshots=keep_snapshots, max_log_bytes=max_log_bytes)
            started = time.monotonic()
            print(f"[pilot_supervisor] Starting worker (restart #{restarts}): {' '.join(cmd)}", flush=True)
            active_proc = subprocess.Popen(cmd)
            rc = active_proc.wait()
            ran_for = time.monotonic() - started
            if stop:
                break
            if ran_for >= healthy_reset_sec:
                backoff = initial_backoff
            restarts += 1
            print(f"[pilot_supervisor] Worker exited (code={rc}) after {ran_for:.1f}s; restarting in {backoff:.1f}s", flush=True)
            if max_restarts is not None and restarts >= max_restarts:
                break
            sleep_end = time.monotonic() + backoff
            while not stop and time.monotonic() < sleep_end:
                time.sleep(min(0.5, sleep_end - time.monotonic()))
            backoff = min(max_backoff, backoff * 2)
    finally:
        lock_fh.close()
    return 0


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--every-minutes", type=int, default=60)
    parser.add_argument("--keep-snapshots", type=int, default=48)
    parser.add_argument("--max-log-mb", type=float, default=5.0)
    args = parser.parse_args()
    if args.every_minutes < 60:
        parser.error("Minimum refresh interval is 60 minutes.")
    raise SystemExit(
        run_supervisor(
            args.folder,
            every_minutes=args.every_minutes,
            keep_snapshots=args.keep_snapshots,
            max_log_bytes=int(args.max_log_mb * 1024 * 1024),
        )
    )


if __name__ == "__main__":
    main()

#!/bin/sh
set -eu

if [ -n "${RAKSHAPATH_PILOT_DIR:-}" ]; then
  mkdir -p "$RAKSHAPATH_PILOT_DIR"
  if [ ! -f "$RAKSHAPATH_PILOT_DIR/nh107_review.geojson" ] && [ -f "/app/backend/data/pilot/nh107_review.geojson" ]; then
    cp "/app/backend/data/pilot/nh107_review.geojson" "$RAKSHAPATH_PILOT_DIR/nh107_review.geojson"
    echo "[start.sh] Seeded nh107_review.geojson into $RAKSHAPATH_PILOT_DIR"
  fi
  # Start exactly one NH107 monitor worker protected by an advisory file lock.
  # Restarts or overlapping processes exit cleanly if another worker holds the lock.
  python3 -c '
import fcntl, os, subprocess, sys
pilot_dir = os.environ["RAKSHAPATH_PILOT_DIR"]
lock_path = os.path.join(pilot_dir, ".monitor.lock")
fh = open(lock_path, "a+")
try:
    fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
except BlockingIOError:
    print("[start.sh] NH107 monitor lock already held; skipping duplicate worker.", flush=True)
    sys.exit(0)
fh.seek(0)
fh.truncate()
fh.write(str(os.getpid()))
fh.flush()
print(f"[start.sh] Starting single NH107 monitor worker for {pilot_dir} (60-min refresh)", flush=True)
subprocess.run([sys.executable, "-m", "ml.pilot_monitor", pilot_dir, "--every-minutes", "60"], check=False)
' &
fi

exec uvicorn raksh_path.api.app:app --host 0.0.0.0 --port "${PORT:-8000}"

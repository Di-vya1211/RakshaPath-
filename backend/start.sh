#!/bin/sh
set -eu

if [ -n "${RAKSHAPATH_PILOT_DIR:-}" ]; then
  mkdir -p "$RAKSHAPATH_PILOT_DIR"
  if [ ! -f "$RAKSHAPATH_PILOT_DIR/nh107_review.geojson" ] && [ -f "/app/backend/data/pilot/nh107_review.geojson" ]; then
    cp "/app/backend/data/pilot/nh107_review.geojson" "$RAKSHAPATH_PILOT_DIR/nh107_review.geojson"
    echo "[start.sh] Seeded nh107_review.geojson into $RAKSHAPATH_PILOT_DIR"
  fi
  # Single locked supervisor with crash auto-restart, backoff, snapshot retention & log rotation.
  python3 -m ml.pilot_supervisor "$RAKSHAPATH_PILOT_DIR" --every-minutes 60 --keep-snapshots 48 --max-log-mb 5 &
fi

exec uvicorn raksh_path.api.app:app --host 0.0.0.0 --port "${PORT:-8000}"

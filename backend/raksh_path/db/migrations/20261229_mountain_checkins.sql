-- Idempotent migration: add mountain_checkins table with per-user client_event_id uniqueness.
-- Safe to run multiple times. DO NOT apply to main Neon DB without approval.

CREATE TABLE IF NOT EXISTS mountain_checkins (
    id TEXT PRIMARY KEY,
    client_event_id TEXT,
    user_id TEXT,
    user_role TEXT DEFAULT 'citizen',
    trail_id TEXT,
    region_id TEXT,
    traveller_name TEXT DEFAULT 'Traveller',
    safety_status TEXT NOT NULL DEFAULT 'SAFE'
        CHECK (safety_status IN ('SAFE', 'NEED_HELP', 'NO_RESPONSE')),
    note TEXT,
    lat DOUBLE PRECISION,
    lon DOUBLE PRECISION,
    recorded_at TEXT NOT NULL,
    expected_return_at TEXT,
    created_at TEXT NOT NULL
);

-- If an older table had a global UNIQUE constraint on client_event_id, drop it safely
ALTER TABLE mountain_checkins
    DROP CONSTRAINT IF EXISTS mountain_checkins_client_event_id_key;

CREATE UNIQUE INDEX IF NOT EXISTS idx_mountain_checkins_user_event
    ON mountain_checkins(user_id, client_event_id)
    WHERE user_id IS NOT NULL AND client_event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_mountain_checkins_user_id ON mountain_checkins(user_id);
CREATE INDEX IF NOT EXISTS idx_mountain_checkins_safety_status ON mountain_checkins(safety_status);
CREATE INDEX IF NOT EXISTS idx_mountain_checkins_region_id ON mountain_checkins(region_id);

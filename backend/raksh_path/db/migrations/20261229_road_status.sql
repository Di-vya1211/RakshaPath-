-- Idempotent migration: NH107 road status ledger (with dataset_sha256) & current view table.
-- Keyed strictly by NH107 pilot segment_id (routing edge_id mapping kept separate).
-- Safe to run multiple times. DO NOT apply to main Neon DB without approval.

CREATE TABLE IF NOT EXISTS road_segment_status_events (
    event_id TEXT PRIMARY KEY,
    segment_id TEXT NOT NULL,
    status TEXT NOT NULL
        CHECK (status IN ('OPEN', 'CAUTION', 'CLOSED', 'UNKNOWN')),
    evidence_source TEXT NOT NULL,
    note TEXT,
    verifier_id TEXT NOT NULL,
    verifier_role TEXT NOT NULL,
    verified_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    dataset_sha256 TEXT NOT NULL,
    report_id TEXT,
    resolved_at TEXT,
    created_at TEXT NOT NULL
);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'fk_road_status_report'
          AND conrelid = 'road_segment_status_events'::regclass
    ) THEN
        ALTER TABLE road_segment_status_events
            ADD CONSTRAINT fk_road_status_report
            FOREIGN KEY (report_id) REFERENCES field_reports(id);
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS road_segment_status_current (
    segment_id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL REFERENCES road_segment_status_events(event_id),
    status TEXT NOT NULL DEFAULT 'UNKNOWN'
        CHECK (status IN ('OPEN', 'CAUTION', 'CLOSED', 'UNKNOWN')),
    evidence_source TEXT NOT NULL,
    note TEXT,
    verifier_id TEXT NOT NULL,
    verifier_role TEXT NOT NULL,
    verified_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    dataset_sha256 TEXT NOT NULL,
    report_id TEXT,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_road_status_events_seg ON road_segment_status_events(segment_id);
CREATE INDEX IF NOT EXISTS idx_road_status_events_unres ON road_segment_status_events(segment_id) WHERE resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_road_status_events_exp ON road_segment_status_events(expires_at);

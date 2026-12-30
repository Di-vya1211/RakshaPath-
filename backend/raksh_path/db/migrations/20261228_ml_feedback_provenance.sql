-- Safe, idempotent migration for ml_feedback_samples provenance & FK linkage.
-- Safe to run multiple times.

ALTER TABLE ml_feedback_samples
  ADD COLUMN IF NOT EXISTS verified_by TEXT,
  ADD COLUMN IF NOT EXISTS verified_at TEXT,
  ADD COLUMN IF NOT EXISTS data_origin TEXT DEFAULT 'unknown',
  ADD COLUMN IF NOT EXISTS is_test INTEGER DEFAULT 0;

ALTER TABLE ml_feedback_samples
  ALTER COLUMN data_origin SET DEFAULT 'unknown',
  ALTER COLUMN is_test SET DEFAULT 0,
  ALTER COLUMN label_verified SET DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'fk_ml_feedback_report'
      AND conrelid = 'ml_feedback_samples'::regclass
  ) THEN
    ALTER TABLE ml_feedback_samples
      ADD CONSTRAINT fk_ml_feedback_report
      FOREIGN KEY (report_id) REFERENCES field_reports(id);
  END IF;
END $$;

-- Backfill the 3 known TEST rows (never delete; exclude from training)
UPDATE ml_feedback_samples
SET data_origin = 'test',
    is_test = 1,
    label_verified = 0
WHERE id IN ('MLF-E7FBBE7EA1', 'MLF-7085C4B1FC', 'MLF-7D0E8D9280');

-- Populate verified_by / verified_at from linked field_reports where missing
UPDATE ml_feedback_samples m
SET verified_by = COALESCE(m.verified_by, f.verified_by),
    verified_at = COALESCE(m.verified_at, f.verified_at)
FROM field_reports f
WHERE m.report_id = f.id
  AND (m.verified_by IS NULL OR m.verified_at IS NULL);

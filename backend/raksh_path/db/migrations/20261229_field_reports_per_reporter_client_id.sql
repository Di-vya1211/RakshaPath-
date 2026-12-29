-- Idempotent migration: scope field_reports.client_report_id uniqueness per authenticated reporter.
-- Safe to run multiple times. DO NOT apply to main Neon DB without approval.

ALTER TABLE field_reports
    DROP CONSTRAINT IF EXISTS field_reports_client_report_id_key;

CREATE UNIQUE INDEX IF NOT EXISTS idx_field_reports_reporter_client_id
    ON field_reports(reporter_id, client_report_id)
    WHERE reporter_id IS NOT NULL
      AND reporter_id NOT IN ('', 'guest-anon', 'citizen_public', 'anonymous')
      AND client_report_id IS NOT NULL;

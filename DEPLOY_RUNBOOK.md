# RakshaPath Deployment Runbook

> **Never put passwords, API keys, or connection strings in Git or chat.**
> Use placeholders below and supply real values via environment variables or your host's secret manager.

## 1. Pre-Deploy: Create a Neon Backup Branch
Always take a copy-on-write snapshot branch of `main` (`br-cold-heart-bsz2dhav`) on project `icy-dust-79810636` before running any schema migration:

```powershell
neon branches create `
  --project-id icy-dust-79810636 `
  --parent main `
  --name backup-pre-pr8-$(Get-Date -Format 'yyyyMMdd-HHmm')
```

Confirm it appears as `ready`:

```powershell
neon branches list --project-id icy-dust-79810636
```

## 2. Apply the 4 Idempotent Migrations (In Order)
Apply each file to `main` (via Neon SQL Editor or `psql` using `$env:DATABASE_URL` — never echo the URL):

1. `backend/raksh_path/db/migrations/20261228_ml_feedback_provenance.sql`
   - Adds `verified_by`, `verified_at`, `data_origin` (`DEFAULT 'unknown'`), `is_test` (`DEFAULT 0`), FK `fk_ml_feedback_report` → `field_reports(id)`, and backfills the 3 known `TEST` rows.
2. `backend/raksh_path/db/migrations/20261229_mountain_checkins.sql`
   - Creates `mountain_checkins` with per-user partial unique index `idx_mountain_checkins_user_event` and `CHECK (safety_status IN ('SAFE', 'NEED_HELP', 'NO_RESPONSE'))`.
3. `backend/raksh_path/db/migrations/20261229_field_reports_per_reporter_client_id.sql`
   - Drops old global `field_reports_client_report_id_key` (`UNIQUE (client_report_id)`) and creates per-authenticated-reporter partial unique index `idx_field_reports_reporter_client_id`.
4. `backend/raksh_path/db/migrations/20261229_road_status.sql`
   - Creates `road_segment_status_events` and `road_segment_status_current` (keyed by NH107 `segment_id`, storing `dataset_sha256`, no `edge_id` column).

*(All 4 migrations are safe to run twice and are backwards-compatible with commit `2bc1e1d`.)*

## 3. Post-Migration Verification Queries
Run these read-only checks on `main`:

```sql
-- 1. Row counts preserved
SELECT 'field_reports' AS tbl, COUNT(*) FROM field_reports
UNION ALL SELECT 'ml_feedback_samples', COUNT(*) FROM ml_feedback_samples
UNION ALL SELECT 'mountain_checkins', COUNT(*) FROM mountain_checkins
UNION ALL SELECT 'road_segment_status_events', COUNT(*) FROM road_segment_status_events
UNION ALL SELECT 'road_segment_status_current', COUNT(*) FROM road_segment_status_current;

-- 2. Old global UNIQUE on field_reports.client_report_id is gone (expect 0 rows)
SELECT conname, pg_get_constraintdef(oid)
FROM pg_constraint
WHERE conrelid = 'field_reports'::regclass
  AND contype = 'u'
  AND pg_get_constraintdef(oid) ILIKE '%client_report_id%';

-- 3. Partial unique indexes & FK constraints exist
SELECT tablename, indexname
FROM pg_indexes
WHERE schemaname = 'public'
  AND indexname IN (
    'idx_field_reports_reporter_client_id',
    'idx_mountain_checkins_user_event',
    'idx_road_status_events_unres'
  );

-- 4. TEST rows excluded from ML training (expect label_verified=0, is_test=1, data_origin='test')
SELECT data_origin, is_test, label_verified, COUNT(*)
FROM ml_feedback_samples
GROUP BY data_origin, is_test, label_verified;
```

## 4. Create the 4 Active `rudraprayag` Accounts (No Passwords in Git/Chat)
Required **before** deploying PR #8 (otherwise NH107 `rudraprayag` reports and `Work completed → Resolved` return HTTP `503`):

1. Sign in as an active `admin` user via `POST /auth/login` to obtain a short-lived Bearer token.
2. Generate strong unique passwords locally in your password manager (never commit or paste them into chat).
3. Create all 4 accounts via `POST /admin/users` with `"jurisdiction_id": "rudraprayag"`:
   - `field_crew` (`"roles": ["field_crew"]`)
   - `dispatcher` (`"roles": ["dispatcher"]`)
   - `commander` (`"roles": ["commander"]`)
   - `district_officer` (`"roles": ["district_officer"]` — default `FINAL_AUTHORITY_ROLE`)
4. Verify each account's official ID via `POST /admin/users/{user_id}/verify-id` with `{"decision": "verified", "note": "<verification note>"}`.
5. Confirm counts (read-only):
   ```sql
   SELECT roles_json, jurisdiction_id, status, COUNT(*)
   FROM users
   WHERE jurisdiction_id = 'rudraprayag' AND status = 'active'
   GROUP BY roles_json, jurisdiction_id, status;
   ```

## 5. Deploy Steps
1. Confirm PR #8 (`feature/road-status` → `develop`) CI is green and merged.
2. Required environment variables on host (Render / Oracle / Railway):
   - `DATABASE_URL` (Neon PostgreSQL pooled URL)
   - `RAKSHAPATH_JWT_SECRET` (strong random secret)
   - `FRONTEND_URL=https://rakshapath-divya.vercel.app` (no trailing slash)
   - `RAKSHAPATH_ENV=development` (keep until non-demo staff accounts replace demo accounts)
   - `RAKSHAPATH_PILOT_DIR` (`/data/nh107` on persistent volume, or `/tmp/nh107` on Render Free)
   - Optional: `FINAL_AUTHORITY_ROLE=district_officer` (default), `ROAD_STATUS_MAX_VALIDITY_MINUTES=120` (default, max 120), `RAKSHAPATH_SACHET_DIR` (optional Sachet preview batch folder)
   - Note: `POST /api/ml/corridor/segments/{segment_id}/status` **requires** `dataset_sha256` matching the active `nh107_review.geojson` features hash (`422` if missing or mismatched), and any optional `report_id` must exist, be verified by an active authorised verifier, not be rejected/duplicate, belong to `rudraprayag`, and unambiguously match that segment within 250 m (rechecked on every read).
3. Deploy the approved commit SHA from `develop`.
4. Smoke-test live:
   - `GET /health/live` → `200`
   - `GET /health/ready` → `200` (`database_backend: "neon_postgresql"`)
   - `OPTIONS /health/ready` with `Origin: https://rakshapath-divya.vercel.app` → `200`
   - `OPTIONS /health/ready` with `Origin: http://localhost:5173` → `200`
   - `OPTIONS /health/ready` with `Origin: https://evil.example` → `400`
   - `GET /api/ml/corridor` → `200` (`segment_count: 45`, `dispatch_allowed: false`)
   - `GET /api/ml/official-alerts/health` → `200` (`preview_only: true`, `dispatch_allowed: false`)
5. Set `VITE_API_BASE_URL` on Vercel to the live backend URL and redeploy the frontend.

## 6. Rollback Plan
- **Application rollback (fastest, zero data loss):** Redeploy the previous known-good commit (`2bc1e1deaa95d5f6094c68b163abdd6f0897e2bd`). All 4 migrations are additive and compatible with `2bc1e1d`.
- **Final Authority quick revert:** Set `FINAL_AUTHORITY_ROLE=admin` in host env vars and restart (no code change or DB change required).
- **Database rollback (only if strictly needed):** Restore `main` from the backup branch created in Step 1 (`backup-pre-pr8-*`) while preserving the pre-restore state under a separate branch:
  ```powershell
  neon branches restore main <backup-branch-name-or-id> `
    --project-id icy-dust-79810636 `
    --preserve-under-name main-before-restore-$(Get-Date -Format 'yyyyMMdd-HHmm')
  ```

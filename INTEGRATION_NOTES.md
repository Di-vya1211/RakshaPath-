# RakshaPath — Integration Notes (`feature/backend`)

> Generated after `git fetch origin`. No merges, table creations, or code changes were made in this step. Contains no secrets or personal data.

## 1. Branch, Latest Commit & PR Targeting `develop`
- **Branch:** `feature/backend`
- **Latest Commit ID:** `47f087f` (`47f087fc75e70e25a4603189fc7a70f182e62294`)
- **Live Backend:** `https://rakshapath-backend-production.up.railway.app` (Railway deployment `54c46ea7-3b88-4b90-957d-bd24410c2f6a`, pinned to `47f087f`, Neon PostgreSQL 17)
- **PR targeting `develop`:** Not yet opened from CLI (`gh` is not installed locally). Compare/open PR link:
  https://github.com/Di-vya1211/RakshaPath-/compare/develop...feature/backend
- **`origin/develop` HEAD:** `f1dd95c` (`Merge pull request #5 from Di-vya1211/feature/ai-ml`)

---

## 2. Actual Neon PostgreSQL Schemas & Anonymized Sample
Queried directly from Neon (`neondb`, project `icy-dust-79810636`).

### `ml_feedback_samples`
| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | `text` | NO | — |
| `report_id` | `text` | NO | — |
| `region_id` | `text` | NO | — |
| `edge_id` | `text` | YES | — |
| `predicted_depth_m` | `double precision` | YES | — |
| `observed_depth_m` | `double precision` | YES | — |
| `vehicle_accessibility` | `text` | YES | — |
| `label_verified` | `integer` | YES | `0` |
| `created_at` | `text` | NO | — |

### Anonymized Sample (`ml_feedback_samples`)
```json
{
  "id": "MLF-7085C4B1FC",
  "region_id": "prayagraj",
  "edge_id": "E_10_rev",
  "predicted_depth_m": 0.068,
  "observed_depth_m": null,
  "vehicle_accessibility": "impassable",
  "label_verified": 0,
  "created_at": "2026-12-28T15:16:29.150409+00:00"
}
```
*(No names, phones, exact coordinates, or user IDs included.)*

### Road-Related Tables
- **`crew_reports`:** `id` (`text`, NOT NULL), `u_node` (`text`, NOT NULL), `v_node` (`text`, NOT NULL), `reason` (`text`, NOT NULL), `reporter` (`text`, NOT NULL), `created_at` (`timestamptz`, default `now()`)
- **`field_reports`:** `id`, `client_report_id`, `region_id`, `reporter_id`, `reporter_callsign`, `reporter_role`, `report_type`, `hazard_type`, `u_node`, `v_node`, `lat`, `lon`, `water_depth_cm`, `vehicle_accessibility`, `severity` (default `3`), `description`, `photo_path`, `voice_note_path`, `verification_status` (default `'pending'`), `verified_by`, `verified_at`, `verification_notes`, `data_origin` (default `'live'`), `workflow_stage` (default `'Reported'`), `track` (default `'standard'`), `assigned_to_user_id`, `assigned_to_role` (default `'field_crew'`), `created_at`, `updated_at`
- **`incidents`:** `id`, `region_id`, `lat`, `lon`, `incident_type`, `severity`, `required_specialty`, `description`, `status`, `disaster_type` (default `'flood'`), `claimed_by`, `claimed_at`, `lock_expires_at`, `data_origin` (default `'simulation'`), `contact_phone`, `resolved_at`, `created_at` (`timestamptz`, default `now()`)
- **`sensor_nodes`:** `id`, `name`, `sensor_type`, `region_id`, `basin_id`, `state`, `district`, `lat`, `lon`, `gateway_id`, `status` (default `'offline'`), `last_heartbeat_at`, `warning_threshold_m`, `danger_threshold_m`, `metadata_json`
- **`sensor_observations`:** `id`, `sensor_id`, `source_id`, `region_id`, `water_level_m`, `water_depth_cm`, `discharge_cumecs`, `rainfall_mm_h`, `abnormal_change` (default `0`), `change_rate_m_h`, `source_timestamp`, `synced_at`, `quality_flag` (default `'ok'`), `is_synthetic` (default `0`), `raw_json`

---

## 3. `POST /reports/field/{report_id}/verify` Format
Defined in `backend/raksh_path/api/app.py` (`FieldReportVerifyRequest` in `backend/raksh_path/db/models.py`).
- **Auth:** `Bearer <JWT>` required — roles: `dispatcher`, `commander`, `admin`.
- **Request JSON:**
  ```json
  {
    "status": "verified",
    "notes": "Confirmed via control room"
  }
  ```
  - `status`: `"verified"` | `"rejected"` | `"duplicate"` (required)
  - `notes`: optional string
  - *(Note: `verify_field_report()` in `reporting.py` also accepts `verified_water_depth_cm: Optional[float]`, which is not yet exposed on the Pydantic request model `FieldReportVerifyRequest`.)*
- **Response JSON (`200 OK`):**
  ```json
  {
    "success": true,
    "report": { "...updated field_reports row..." },
    "graph_updated": true,
    "ml_sample_recorded": true,
    "route_safety_alerts": [ "...included when graph_updated=true..." ],
    "reoptimization": { "...included when graph_updated=true..." }
  }
  ```
- **Errors:** `400` if invalid status or report not found; `401`/`403` on missing/unauthorized role.

---

## 4. Requirement Status Matrix

| Requirement | Status | Evidence |
|---|---|---|
| Road segments | **exists** | `backend/raksh_path/core/road_graph.py`, `backend/raksh_path/api/pilot_routes.py` (`NH107-[0-9a-f]{20}` GeoJSON segments, `GET /api/ml/corridor`), `backend/raksh_path/core/segment_review.py` |
| `OPEN` / `CAUTION` / `CLOSED` / `UNKNOWN` status | **partial** | Pure shadow-mode evaluator exists in `backend/raksh_path/core/pilot_status.py` (`assess()` enforces those 4 statuses, `preview_only=True`, `dispatch_allowed=False`); not yet persisted in a dedicated DB table. |
| Verifier records with expiry | **partial** | `Decision` dataclass with `verified_at`, `expires_at`, `source`, `operator` exists in `backend/raksh_path/core/pilot_status.py`; `field_reports` has `verified_by`/`verified_at` without an `expires_at` column. |
| Auto-expiry to `UNKNOWN` | **partial** | Implemented in-memory at read time in `backend/raksh_path/core/pilot_status.py` (`stop-start > max_age` or `now >= stop` returns `status="UNKNOWN"`, `reason="expired_or_invalid_time"`). No DB table/scheduled job yet. |
| Traveller enrolment with consent and retention | **missing** | No DB table or backend API for traveller enrolment, explicit consent records, or retention purge policy found in `backend/raksh_path/`. |
| `SAFE` / `NEED_HELP` / `NO_RESPONSE` | **missing** | No check-in state enum/table or API implementing `SAFE` / `NEED_HELP` / `NO_RESPONSE` found in `backend/raksh_path/`. |
| Unacknowledged dashboard API | **missing** | No endpoint listing unacknowledged traveller check-ins exists. (`GET /api/v1/workflow/queue` only covers `field_reports`.) |
| Human-approved rescue with audit | **partial** | `reoptimization_proposals` + `POST /dispatch/proposals/{id}/decide` and `POST /api/v1/workflow/reports/{id}/transition` enforce human role approval with hash-chained audit logs (`backend/raksh_path/core/security.py`, `backend/raksh_path/core/workflow_engine.py`, `backend/raksh_path/api/app.py`). Not yet connected to a traveller `NEED_HELP`/`NO_RESPONSE` table. |
| Offline sync and SMS | **partial** | Offline-first idempotency via `client_report_id` exists in `field_reports` (`backend/raksh_path/db/database.py`, `backend/raksh_path/core/reporting.py`), and `submit_sos` builds an `sms_payload` text template (`backend/raksh_path/integrations/emergency_services.py`). No real SMS gateway provider integration exists. |
| Verified reports feeding ML | **exists** | `verify_field_report()` in `backend/raksh_path/core/reporting.py` writes to `ml_feedback_samples` with `label_verified` defaulting to `0` (`1` only when an authorized role reports/verifies a real measurement) and `GET /reports/ml-feedback` exposes them. Note: automated retraining loop is not wired. |

---

## 5. Expected Conflicts with `origin/develop`
- Checked via `git merge-tree $(git merge-base HEAD origin/develop) HEAD origin/develop`.
- **`origin/develop` HEAD (`f1dd95c`) is already merged into `feature/backend` (commit `119c32f`).**
- **Current conflicts:** **None (`0` conflicts)** across all files, including:
  - `backend/raksh_path/api/app.py` — clean (0 conflicts)
  - `backend/requirements.txt` — clean (already resolved to keep `psycopg[binary]>=3.2.0`, `pandas>=2.0`, and `joblib>=1.3`)
  - `backend/raksh_path/core/reporting.py` — clean (0 conflicts)

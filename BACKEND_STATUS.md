# RakshaPath — Backend Status (Member 3)

- **Branch:** `feature/backend` (`https://github.com/Di-vya1211/RakshaPath-/tree/feature/backend`)
- **Commit:** See latest commit on `feature/backend` (updated after pushing this file)
- **Database:** Neon PostgreSQL 17 (`rakshapath-db` / `icy-dust-79810636`, database `neondb`, region `aws-ap-southeast-1`, 24 tables provisioned)
- **Existing Railway Service:** `rakshapath-backend` (`https://rakshapath-backend-production.up.railway.app`)
  - **Live Status (2026-12-28):** Running an older build (`build_sha: fcd1dd106ce8fc5b18ffb81425e7cb5b8769fe29`) from `tanujthakur9027-stack/RakshaPath-`, with **no environment variables defined** (`DATABASE_URL`, `RAKSHAPATH_JWT_SECRET`, `FRONTEND_URL` are unset).
  - `GET /` → `200 OK`
  - `GET /ops/status` → `200 OK`
  - `GET /health/live` → `404 Not Found` (not deployed from `feature/backend` yet)
  - `GET /health/ready` → `404 Not Found` (not deployed from `feature/backend` yet)

---

## 1. SOS Wording Fix
- Replaced `"Civilian SOS registered. Emergency dispatch alerted."` and `"dispatched_to_rakshapath_command..."` in:
  - `backend/raksh_path/api/app.py` (`POST /civilian/sos` response + `citizen.report` WebSocket payload)
  - `backend/raksh_path/integrations/emergency_services.py` (`submit_sos` return value + `sos_record` + `sos.created` WebSocket payload)
- Exact wording now returned (when live CAD credentials are not configured):
  > `"DEMO ONLY: no emergency services have been contacted. If you are in danger, call 112 now."`
- Added explicit flags: `is_demo: true`, `real_dispatch: false`.
- **Frontend/test dependency check:** No frontend file or test asserts on `"Emergency dispatch alerted"` or `"dispatched_to_rakshapath_command"`. `frontend/src/api/client.js:915` calls `/civilian/sos`; `tests/test_rakshapath3.py` checks `share_token is not None` and `"dial_112" in sos_data["offline_fallback"]`. Frontend files were **not** edited.

## 2. Security Checks & CORS
- `/auth/switch-role` now verifies the requested role against the persisted user record (`get_user_record`) instead of trusting stale JWT claims. Tested: citizens receive `403` attempting to switch to `field_crew`, `dispatcher`, `commander`, or `admin`.
- Added `_sanitize_report_for_viewer()` to both `GET /reports` and `GET /reports/field`: non-staff non-owner callers see `reporter_id: "redacted"`, `reporter_callsign: "Citizen"`, no `client_report_id`, and `lat`/`lon` rounded to 2 decimals (`gps_precision: "area_masked"`).
- Restricted CORS in `backend/raksh_path/api/app.py` to `http://localhost:5173` plus comma-separated origins from `FRONTEND_URL` (documented in `.env.example`). Verified `http://localhost:5173` is allowed and `https://evil.example` is rejected.

## 3. Full Test Suite (Local)
Command:
```powershell
$env:PYTHONPATH="backend"; py -3.11 -m pytest -q tests backend/tests
```
Result:
```text
90 passed, 1 warning in 30.43s
```

## 4. Auth Flow (Local SQLite — Live Neon Pending Env Vars)
Live verification against Neon on Railway is **pending** until `rakshapath-backend` deploys `feature/backend` with `DATABASE_URL`, `RAKSHAPATH_JWT_SECRET`, and `FRONTEND_URL`. Local run output:
```text
POST /auth/register: 201 {'success': True}
POST /auth/login: 200 role= citizen has_tokens= True
POST /auth/refresh: 200 has_new_access_token= True
GET /auth/me: 200 sub= TEST_CIT_5a0e59 role= citizen
POST /auth/logout: 200 {'success': True, 'message': 'Session revoked.'}
GET /auth/me (after logout): 401 {'detail': 'Authentication session has been revoked'}
```

## 5. End-to-End Workflow Trace on ONE Report ID (`FREP-3185B165`, TEST accounts, Local)
```text
STEP 0 | POST /reports                                            | role=citizen    | HTTP 200 | stage=Reported          | 2026-12-28T14:14:33.789210+00:00
STEP 1 | POST /api/v1/workflow/reports/FREP-3185B165/transition   | role=field_crew | HTTP 200 | stage=Assigned          | 2026-12-28T14:14:33.838543+00:00
STEP 2 | POST /api/v1/workflow/reports/FREP-3185B165/transition   | role=field_crew | HTTP 200 | stage=Accepted          | 2026-12-28T14:14:33.871577+00:00
STEP 3 | POST /api/v1/workflow/reports/FREP-3185B165/transition   | role=field_crew | HTTP 200 | stage=Arrived           | 2026-12-28T14:14:33.905882+00:00
STEP 4 | POST /api/v1/workflow/reports/FREP-3185B165/transition   | role=field_crew | HTTP 200 | stage=Field verified    | 2026-12-28T14:14:33.977619+00:00
STEP 5 | POST /api/v1/workflow/reports/FREP-3185B165/transition   | role=dispatcher | HTTP 200 | stage=Dispatch verified | 2026-12-28T14:14:34.074143+00:00
STEP 6 | POST /api/v1/workflow/reports/FREP-3185B165/transition   | role=commander  | HTTP 200 | stage=Approved          | 2026-12-28T14:14:34.100034+00:00
STEP 7 | POST /api/v1/workflow/reports/FREP-3185B165/transition   | role=field_crew | HTTP 200 | stage=Work completed    | 2026-12-28T14:14:34.126228+00:00
STEP 8 | POST /api/v1/workflow/reports/FREP-3185B165/transition   | role=admin      | HTTP 200 | stage=Resolved          | 2026-12-28T14:14:34.152415+00:00
```
Final timeline (`GET /api/v1/workflow/reports/FREP-3185B165/timeline`, `HTTP 200`, `current_stage=Resolved`, `entries=9`):
```text
2026-12-28T14:14:33.809791+00:00 | None -> Reported                  | by TEST_CITIZEN_01 (citizen)       | next=field_crew
2026-12-28T14:14:33.856595+00:00 | Reported -> Assigned              | by TEST_FIELD_CREW_01 (field_crew) | next=field_crew
2026-12-28T14:14:33.887125+00:00 | Assigned -> Accepted              | by TEST_FIELD_CREW_01 (field_crew) | next=field_crew
2026-12-28T14:14:33.925566+00:00 | Accepted -> Arrived               | by TEST_FIELD_CREW_01 (field_crew) | next=field_crew
2026-12-28T14:14:34.059688+00:00 | Arrived -> Field verified         | by TEST_FIELD_CREW_01 (field_crew) | next=dispatcher
2026-12-28T14:14:34.086478+00:00 | Field verified -> Dispatch verified | by TEST_DISPATCHER_01 (dispatcher)| next=commander
2026-12-28T14:14:34.112258+00:00 | Dispatch verified -> Approved     | by TEST_COMMANDER_01 (commander)   | next=field_crew
2026-12-28T14:14:34.137090+00:00 | Approved -> Work completed        | by TEST_FIELD_CREW_01 (field_crew) | next=admin
2026-12-28T14:14:34.162380+00:00 | Work completed -> Resolved        | by TEST_ADMIN_01 (admin)           | next=None
```

## 6. Neon `ml_feedback_samples` Schema & Sample
Queried directly from Neon project `icy-dust-79810636` (`neondb`):

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | `text` | NO | — |
| `report_id` | `text` | NO | — |
| `region_id` | `text` | NO | — |
| `edge_id` | `text` | YES | — |
| `predicted_depth_m` | `double precision` | YES | — |
| `observed_depth_m` | `double precision` | YES | — |
| `vehicle_accessibility` | `text` | YES | — |
| `label_verified` | `integer` | YES | `1` |
| `created_at` | `text` | NO | — |

- **Current row count in Neon:** `0` (no sample row yet because live backend is not yet connected to Neon).

## 7. Official Disaster Data Source Audit
Evidence: live `GET https://rakshapath-backend-production.up.railway.app/ops/status` (2026-12-28T14:14:03Z) and `backend/raksh_path/sensors/adapters.py`:

| Source ID | Status | Evidence |
|---|---|---|
| `open_meteo_weather` | **live** | `status: "connected"`, `is_live_verified: true`, synced `2026-12-28T14:13:17.61Z` |
| `open_meteo_flood` | **live** | `status: "connected"`, `is_live_verified: true`, synced `2026-12-28T14:13:20.36Z` (`discharge_cumecs: 26.93`) |
| `imd_radar` | **not integrated** | `status: "not_configured"` — missing `IMD_API_URL`, `IMD_API_KEY` |
| `cwc_gauge` | **not integrated** | `status: "not_configured"` — missing `CWC_API_URL`, `CWC_API_KEY` |
| `ndma_sachet` | **not integrated** | `status: "not_configured"` — missing `NDMA_SACHET_FEED_URL` |
| `sentinel1_flood` | **not integrated** | `status: "not_configured"` — missing `SENTINEL1_API_URL`, `SENTINEL_HUB_TOKEN` |
| `isro_bhuvan` | **not integrated** | `status: "not_configured"` — missing `BHUVAN_API_URL`, `BHUVAN_API_TOKEN` |
| `google_flood_hub` | **not integrated** | `status: "not_configured"` — missing `GOOGLE_FLOOD_HUB_URL`, `GOOGLE_FLOOD_HUB_KEY` |
| `incois_coastal` | **not integrated** | `status: "not_configured"` — missing `INCOIS_API_URL`, `INCOIS_API_KEY` |
| `bro_mountain` | **not integrated** | `status: "not_configured"` — missing `BRO_ADVISORY_URL`, `BRO_API_KEY` |
| `gsi_landslide` | **not integrated** | `status: "not_configured"` — missing `GSI_LANDSLIDE_URL`, `GSI_API_KEY` |
| `gtfs_realtime` | **not integrated** | `status: "not_configured"` — missing `GTFS_RT_FEED_URL`, `GTFS_RT_API_KEY` |
| `erss_112` | **mock (demonstration adapter)** | `status: "demonstration_adapter"`, `authorized_live_cad: false` |
| `amb_108` | **mock (demonstration adapter)** | `status: "demonstration_adapter"`, `authorized_live_cad: false` |
| `hospital_hmis` | **mock (demonstration adapter)** | `status: "demonstration_adapter"`, `authorized_live_cad: false` |
| `ndma_gateway` | **mock (demonstration adapter)** | `status: "demonstration_adapter"`, `authorized_live_cad: false` |
| `shelter_db` | **local DB only** | `status: "connected_local_db"` |

## 8. Pending Actions Before Full Live Verification
1. Switch Railway service `rakshapath-backend` source from `tanujthakur9027-stack/RakshaPath-` to `Di-vya1211/RakshaPath-` branch `feature/backend` (using `Dockerfile.backend`), OR redeploy a fresh service from `feature/backend`.
2. Set Railway env vars: `DATABASE_URL` (Neon pooled URI), `RAKSHAPATH_JWT_SECRET`, and `FRONTEND_URL`.
3. Re-run live checks on `/health/live`, `/health/ready` (confirm `database_backend: "neon_postgresql"`), auth flow, full E2E workflow trace, and populate 1 anonymized verified sample in `ml_feedback_samples`.

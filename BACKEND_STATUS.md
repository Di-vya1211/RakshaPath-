# RakshaPath — Backend Status (Member 3)

- **Live URL:** `https://rakshapath-backend-production.up.railway.app`
- **Railway Service:** `rakshapath-backend` (`d1dadde7-ac08-4b56-80aa-8175df1568ea`, owner: Tanuj Kumar Singh / `@tanujthakur9027-stack`)
- **Branch:** `feature/backend` (`https://github.com/Di-vya1211/RakshaPath-/tree/feature/backend`)
- **Deployed Commit:** `9eefc8e` (`Dockerfile.backend`, `healthcheckPath: /health/ready`, `healthcheckTimeout: 180`)
- **Database:** Neon PostgreSQL 17 (`rakshapath-db` / `icy-dust-79810636`, database `neondb`, region `aws-ap-southeast-1`, 24 tables)
- **Env Vars Configured (names only):** `DATABASE_URL`, `FRONTEND_URL`, `RAKSHAPATH_ENV`, `RAKSHAPATH_JWT_SECRET`
- **PR to `develop`:** https://github.com/Di-vya1211/RakshaPath-/compare/develop...feature/backend *(0 conflicts with `origin/develop` `f1dd95c`)*

---

## 1. Live Health & Auth Flow (Neon PostgreSQL)
```text
GET  /health/live   -> HTTP 200: {'status': 'ok', 'service': 'rakshapath-api'}
GET  /health/ready  -> HTTP 200: {'status': 'ready', 'database': 'connected', 'database_backend': 'neon_postgresql', 'jwt_secret_configured': True}

POST /auth/register (TEST account) -> HTTP 201
POST /auth/login                   -> HTTP 200 (role=citizen, tokens issued)
POST /auth/refresh                 -> HTTP 200 (new access token issued)
GET  /auth/me                      -> HTTP 200
POST /auth/logout                  -> HTTP 200 ('Session revoked.')
```
Neon confirmed `users`, `field_reports`, and `revoked_tokens` (`revoked_count=1`) persisted directly in PostgreSQL.

## 2. All 6 Live ML Endpoints (Railway)
```text
GET  /api/ml/health                               -> HTTP 200 {"model":"rain_research_v1","status":"ready","inference_backend":"portable_json","research_only":true,"weather_provider":"not_checked","flood_prediction":false}
POST /api/ml/rainfall {lat:27.1767, lon:78.0081}  -> HTTP 200 {"status":"available","date_ist":"2026-12-28","daily_rain_estimate_mm":0.969,"model":"rain_research_v1","inference_backend":"portable_json",...}
POST /api/ml/weather  {lat:27.1767, lon:78.0081}  -> HTTP 200 {"status":"available","precipitation_mm":9.2,"snowfall_cm":0.0,"peak_sampled_wind_kmh":11.5,"peak_gust_kmh":25.9,"source":"Open-Meteo",...}
POST /api/ml/terrain  {lat:27.1767, lon:78.0081}  -> HTTP 200 {"elevation_m":170.0,"slope_deg":0.7161599454704085,"local_relief_m":4.0,"source":"Copernicus GLO-90 via Open-Meteo"}
POST /api/ml/mountain {lat:30.7352, lon:79.0669}  -> HTTP 200 {"mode":"mountain","status":"available","official_alerts":"not_checked","source":"Open-Meteo",...}
POST /api/ml/coastal  {lat:18.9220, lon:72.8347}  -> HTTP 200 {"mode":"coastal","status":"available","official_alerts":"not_checked","source":"Open-Meteo",...}
```

## 3. Live SOS Demo Wording
```text
POST /civilian/sos -> HTTP 200
  message: "DEMO ONLY: no emergency services have been contacted. If you are in danger, call 112 now."
  is_demo: true
  real_dispatch: false
  delivery_status: "demo_only_no_emergency_services_contacted"
```

## 4. Live E2E Workflow (`FREP-2EE9B406`, TEST data only)
```text
STEP 0 | POST /reports                                           | role=citizen    | HTTP 200 | stage=Reported          | 2026-12-28T14:44:21.990541+00:00
STEP 1 | POST /api/v1/workflow/reports/FREP-2EE9B406/transition  | role=field_crew | HTTP 200 | stage=Assigned          | 2026-12-28T14:44:53.936748+00:00
STEP 2 | POST /api/v1/workflow/reports/FREP-2EE9B406/transition  | role=field_crew | HTTP 200 | stage=Accepted          | 2026-12-28T14:45:57.606046+00:00
STEP 3 | POST /api/v1/workflow/reports/FREP-2EE9B406/transition  | role=field_crew | HTTP 200 | stage=Arrived           | 2026-12-28T14:46:16.009081+00:00
STEP 4 | POST /api/v1/workflow/reports/FREP-2EE9B406/transition  | role=field_crew | HTTP 200 | stage=Field verified    | 2026-12-28T14:46:34.728384+00:00
STEP 5 | POST /api/v1/workflow/reports/FREP-2EE9B406/transition  | role=dispatcher | HTTP 200 | stage=Dispatch verified | 2026-12-28T14:46:53.154481+00:00
STEP 6 | POST /api/v1/workflow/reports/FREP-2EE9B406/transition  | role=commander  | HTTP 200 | stage=Approved          | 2026-12-28T14:47:11.954743+00:00
STEP 7 | POST /api/v1/workflow/reports/FREP-2EE9B406/transition  | role=field_crew | HTTP 200 | stage=Work completed    | 2026-12-28T14:47:30.530892+00:00
STEP 8 | POST /api/v1/workflow/reports/FREP-2EE9B406/transition  | role=admin      | HTTP 200 | stage=Resolved          | 2026-12-28T14:47:45.593516+00:00
```
Final timeline (`GET /api/v1/workflow/reports/FREP-2EE9B406/timeline`): `HTTP 200`, `current_stage=Resolved`, `entries=9`.

## 5. Live Privacy Check (Second Citizen vs First Citizen)
```text
GET /reports?region_id=prayagraj&limit=200 (citizen 2)              -> HTTP 200 | reporter_id=redacted | callsign=Citizen | description=None | gps_precision=area_masked
GET /api/v1/workflow/reports/FREP-2EE9B406/timeline (citizen 2)     -> HTTP 403 | {'detail': "Not authorized to view this report's timeline"}
GET /api/v1/workflow/reports/FREP-2EE9B406/timeline (anonymous)     -> HTTP 401
```

## 6. Live CORS Preflight (`https://rakshapath-divya.vercel.app`)
```text
OPTIONS /health/ready -> HTTP 400
  access-control-allow-credentials: true
  access-control-allow-headers: Authorization,Content-Type
  access-control-allow-methods: DELETE, GET, HEAD, OPTIONS, PATCH, POST, PUT, QUERY
  access-control-max-age: 600
  vary: Origin, Access-Control-Request-Method, Access-Control-Request-Headers, Access-Control-Request-Private-Network
  x-request-id: req-5aab2a185fda
```
**Pending fix:** No `access-control-allow-origin` header was returned — update `FRONTEND_URL` in Railway to `https://rakshapath-divya.vercel.app` (exact origin, no trailing slash).

## 7. Verify Request/Response & Anonymized `ml_feedback_samples` Row (Neon)
Request:
```json
POST /reports/field/FREP-2EE9B406/verify
{"status": "verified", "notes": "TEST authorized dispatcher verification"}
```
Response:
```text
HTTP 200 | success=True | graph_updated=True | ml_sample_recorded=True
```
Column default verified on Neon: `label_verified integer DEFAULT 0` (set to `1` only on authorized verification).

Anonymized Neon row:
```json
{
  "id": "MLF-7D0E8D9280",
  "region_id": "prayagraj",
  "edge_id": "E_10_rev",
  "predicted_depth_m": 0.068,
  "observed_depth_m": 0.32,
  "vehicle_accessibility": "high_clearance_only",
  "label_verified": 1,
  "created_at": "2026-12-28T14:48:12.874774+00:00"
}
```

## 8. Railway Logs Check for `502` After Logout
- At `14:41:06.610Z`, `POST /auth/logout` returned `200 OK` with **no Python traceback or exception**.
- At `14:41:24.672Z` (18s later), Uvicorn logged a fresh container startup (`Loading cached graph for region 'prayagraj'...` → `Uvicorn running on http://0.0.0.0:8080` at `14:41:29.821Z`).
- A similar silent restart occurred once mid-workflow around `14:44:58Z` before resuming cleanly. Likely cause: Railway container memory/infra restart during sustained synchronous cross-region Neon queries (`iad` ↔ `ap-southeast-1`). **Pending improvement:** add connection pooling (`psycopg_pool`) and/or move Railway region closer to `ap-southeast-1` if restarts recur.

## 9. Remaining Pending Items
1. Set `FRONTEND_URL=https://rakshapath-divya.vercel.app` on Railway so CORS preflight returns `200 OK` with `access-control-allow-origin`.
2. Switch `RAKSHAPATH_ENV=production` on Railway after integration testing (disables demo accounts and `/auth/token`).
3. Open & review the PR from `feature/backend` to `develop` (0 conflicts). Do **not** merge until reviewed.
4. Connect official disaster feeds (`IMD`, `CWC`, `NDMA`, `INCOIS`, `BRO`, `GSI`, `112/108 CAD`, `HMIS`) once agency credentials are approved.

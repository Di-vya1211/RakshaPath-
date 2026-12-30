# Member 3 — Backend, Database & Role Management Design

**Date:** 2026-12-26  
**Approach Selected:** Option A — Upgrade FastAPI + SQLite (`backend/raksh_path/`) as the single source of truth (Postgres-ready schema).

## 1. Intent & Goals
Complete all Member 3 deliverables on top of the existing FastAPI backend without breaking any of the 80 passing baseline tests:
1. Centralized SQLite persistence for all auth, role, notification, workflow, and enterprise records, with real-time WebSocket sync across all 13 roles.
2. Secure authentication with persisted users/revoked tokens, official ID verification workflow, and strict RBAC + org/jurisdiction isolation.
3. Full interconnection of all 13 canonical roles from `frontend/src/api/workflow.mjs`.
4. Server-enforced reporting workflow (`Citizen → Field Crew → Dispatcher → Commander → Resolution`, plus `fleet` and `bus` tracks).
5. Automatic report assignment, persistent notifications, and per-report status timeline tracking.
6. Company registration, employee management, and fleet management CRUD with DB-backed API keys.
7. API security headers, request-ID tracing, liveness/readiness probes, and deployment configuration alignment.

## 2. Non-Goals
- Duplicating the new backend state machine inside `server/workspaces.mjs` (Vercel Blob pilot API).
- Changing frontend UI views beyond keeping API compatibility intact.
- Introducing external paid services (Redis, managed Postgres, SMS/email gateways).

## 3. Architecture & Changes

### A. Database Schema (`backend/raksh_path/db/database.py`)
Add standard SQL tables (SQLite now, Postgres-compatible SQL):
- `users` — persisted accounts, roles, scopes (`organization_id`, `jurisdiction_id`, `facility_id`), `official_id`, `id_verification_status`, `verified_by`, `verified_at`.
- `revoked_tokens` — persisted JWT `jti` revocation list.
- `organizations`, `org_employees`, `org_vehicles`, `org_delay_evidence`, `org_api_keys` — enterprise & fleet persistence.
- `notifications` — recipient user/role/region/org scoped alerts with read tracking.
- `report_workflow_history` — immutable transition log per report (`from_status`, `to_status`, `actor_id`, `actor_role`, `assigned_to_user_id`, `assigned_to_role`, `note`, `track`, `created_at`).
- Extend `field_reports` with `workflow_stage`, `track`, `assigned_to_user_id`, `assigned_to_role`, `updated_at`.

Keep `USER_STORE` and `REVOKED_JTIS` synced via write-through/read-through helpers so existing tests using `monkeypatch.setitem(USER_STORE, ...)` continue passing.

### B. 13 Roles, Auth & Official ID Verification (`backend/raksh_path/core/security.py`, `app.py`)
- Add `driver` to `ROLES`, `ROLE_ALIAS_MAP`, and `ROLE_PERMISSIONS`.
- Update `create_user_admin` to persist org/jurisdiction/facility/official ID fields.
- Add official ID verification endpoints:
  - `POST /auth/official-id/submit`
  - `GET /admin/id-verifications`
  - `POST /admin/id-verifications/{user_id}/decide`
- Update `ws_manager.py` `EVENT_ROLE_MATRIX` to cover all 13 roles plus notification and workflow events.

### C. Interconnected Workflow, Auto-Assignment & Notifications (`backend/raksh_path/core/workflow_engine.py`)
- Mirror the exact 13-role state machine from `frontend/src/api/workflow.mjs`:
  - Standard: `Reported → Assigned → Accepted → Arrived → Field verified/Disputed → Dispatch verified/Recheck → Approved/Recheck → Work completed → Resolved/Recheck`
  - Fleet track (`track="fleet"`): `Dispatch verified → Safety review → Safety cleared → Approved → Work completed → Resolved`
  - Bus track (`track="bus"`): `Dispatch verified → Diversion requested → Proposed → Authorized → Diverted → Reopen service → Resolved`
- Auto-assignment picks an active user matching the next required role (and region/org scope when present) with the lowest open report count.
- Every creation and transition writes to `report_workflow_history`, appends to the hash-chained audit log, creates a persistent notification, and pushes a real-time WebSocket event.
- Endpoints:
  - `GET /api/v1/roles/matrix`
  - `POST /api/v1/workflow/reports/{report_id}/transition`
  - `GET /api/v1/workflow/reports/{report_id}/timeline`
  - `GET /api/v1/workflow/queue`
  - `GET /api/v1/notifications`
  - `POST /api/v1/notifications/{notification_id}/read`
  - `POST /api/v1/notifications/read-all`

### D. Company, Employee & Fleet Backend (`backend/raksh_path/core/enterprise.py`, `v1_router.py`)
- Persist organizations, employees, vehicles, delay evidence, and API keys in SQLite.
- Endpoints (all enforcing strict `organization_id` isolation):
  - `POST /api/v1/company/register`
  - `GET/POST /api/v1/company/employees`, `PATCH/DELETE /api/v1/company/employees/{employee_id}`
  - `GET/POST /api/v1/company/vehicles`, `PATCH/DELETE /api/v1/company/vehicles/{vehicle_id}`
  - `GET /api/v1/company/api-keys`, `DELETE /api/v1/company/api-keys/{key_id}`

### E. API Security & Deployment (`backend/raksh_path/api/app.py`)
- HTTP middleware adding `X-Request-ID`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, and `Strict-Transport-Security` (in production).
- Health endpoints: `GET /health/live` and `GET /health/ready` (verifies DB connectivity).
- Startup warning if `RAKSHAPATH_ENV=production` without `RAKSHAPATH_JWT_SECRET`.

## 4. Verification Plan
- Add `tests/test_member3_backend.py` covering:
  - DB persistence across user/revoked-token/org/notification/workflow tables
  - Official ID submission & admin verification/rejection
  - All 13 roles in `roles/matrix` and WebSocket role coverage
  - Complete workflow transitions across standard, `fleet`, and `bus` tracks (including unauthorized role rejections and missing-note rejections)
  - Auto-assignment & notifications read/read-all
  - Company registration, employee CRUD, fleet CRUD, API key list/revoke, and cross-org 403 isolation
  - Security headers, `X-Request-ID`, `/health/live`, `/health/ready`
- Run full suite: `$env:PYTHONPATH="backend"; py -3.11 -m pytest -q tests backend/tests`.

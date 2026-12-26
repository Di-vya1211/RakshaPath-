# Citizen accounts and role sign-in

Open /#/login and select Sign Up. Registration is citizen-only. Enter a display name, a unique user ID or email as a login name, and a password of 12–128 characters. Login names are case insensitive. No mailbox verification or automated password recovery is provided.

The public Vercel deployment uses /api/account with a private Vercel Blob store. The server requires BLOB_READ_WRITE_TOKEN and the root package dependencies. Never expose storage tokens to the client. The function stores salted scrypt hashes and one active session per account. An eight-hour HttpOnly cookie restores the session. Login on another browser replaces the earlier session. Contact lists remain browser-local and scoped by account. Citizen login does not authenticate against the external emergency backend.

## Interactive staff exercise

Choose any role, select Fill demo credentials and log in. The shared values demo.raksha and Practice@2026 open fictional browser data only. Direct demo links also work. No private team access is granted. Switch demo role on the same browser to follow the review chain in BUSINESS_PILOT.md. Submit a new practice report, choose Field Crew and claim the inspection, then follow the Next label on the report. Reset demo removes local exercise data including optional photos. Use fictional information only.

For private workspaces follow BUSINESS_PILOT.md. A private team Commander has authority in that team only. Government authentication requires a separate integration.

The legacy /api/preview endpoint is not needed by this UI. It only returns example data. Keep the two deployment types separate. For wider rollout add verified recovery, distributed rate limits, access monitoring and appropriate storage controls. The built-in request limiter is per instance.

## Organization deployment

The credential flow requires a separate deployment of the updated FastAPI backend. Provision staff through the authenticated admin workflow at POST /admin/users after verifying their IDs with their organization. Only citizens can register through POST /auth/register. Do not deploy real accounts against the in-memory USER_STORE. Replace it with persistent organization-scoped storage first. Configure production mode, approved origins, secrets and a verified administrator. Confirm backend role enforcement and tenant isolation before admitting users.

For an authorized pilot, build the frontend with VITE_API_BASE_URL pointing to that HTTPS server and VITE_VERIFIED_LOGIN=true. Rebuild after setting both variables. Never put passwords or signing keys in frontend variables. The form sends the selected role, user ID and password to /auth/login. A missing, demo or mismatched identity cannot start a staff session. Crew unit comes from the server. The role selector grants no permissions.

## Checks

Run PYTHONPATH=backend python -m pytest -q tests backend/tests from the repository root, and npm run build from frontend. Keep live dispatch disabled unless the provider integration is approved.

# Note for M3: Misleading SOS Backend Wording

While auditing Member 2 SOS honesty on `feature/navigation`, we found two backend strings that overstate what actually happened when live 112/108 CAD bridges are not configured. No backend files were modified on `feature/navigation`.

## Findings

1. **`backend/raksh_path/api/app.py` line 1722 (`POST /civilian/sos`)**
   - Currently returns:
     ```json
     "message": "Civilian SOS registered. Emergency dispatch alerted."
     ```
   - Issue: Even when `CAD_112_API_URL` and `CAD_108_API_URL` are unset, this claims emergency dispatch was alerted.
   - Requested fix: Return neutral status text based on whether a live CAD adapter actually accepted the request, e.g.:
     - Live CAD unconfigured: `"SOS saved in RakshaPath demo log only. No emergency service has been notified. Call 112."`
     - Live CAD configured (unacknowledged): `"SOS request submitted to configured dispatch bridge. Awaiting acknowledgement."`

2. **`backend/raksh_path/integrations/emergency_services.py` line 213 (`submit_sos`)**
   - Currently sets:
     ```python
     "delivery_status": "dispatched_to_rakshapath_command" + ("_and_official_cad" if (cad_112_live or cad_108_live) else "_demo_cad")
     ```
   - Issue: Uses the word `dispatched` before any responder or CAD desk confirms receipt, and mixes `"dispatched"` with `"_demo_cad"`.
   - Requested fix: Use explicit non-misleading states such as:
     - `demo_only_not_dispatched` (when neither CAD bridge is live)
     - `saved_pending_cad_ack` (when a live CAD bridge is configured, until acknowledgement arrives)
     - `acknowledged` (only after explicit acknowledgement)
   - Also check `backend/raksh_path/db/database.py` line 307 & line 935, where `delivery_status` defaults to `'delivered'` instead of `'unconfirmed'` / `'demo_only_not_dispatched'`.

3. **No automatic SMS to trusted contacts**
   - `emergency_contacts` are stored on the SOS record only — no SMS/WhatsApp provider sends messages to them. Please keep the API contract explicit (e.g., `"contacts_notified": false`) so clients never imply contacts received an alert.

## Frontend safeguard in place
On `feature/navigation`, the frontend ignores `res.message` and treats any non-live / demo CAD response strictly as:
> "Demo only - no emergency service has been notified. Call 112."

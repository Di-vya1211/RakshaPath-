# RakshaPath fleet pilot

[Open the workspace](https://rakshapath-divya.vercel.app/#/business)

## Set up the team

1. The owner signs up as a Citizen with a unique ID, a display name and a password of 12 to 128 characters. Use the workspace link above or Profile → Company workspace. Create a workspace. The creator manages this workspace only.
2. Share the company code privately. A second person signs up with their own account, opens the workspace and selects Request access. Each account can belong to one workspace at a time.
3. Confirm the member reference independently. Approve citizens as Citizen. For staff, verify their employment, assignment and ID against the organization roster before entering the unique staff ID and confirming the check. The application records a manual check. It has no connection to a government registry. Members must sign in again with the selected role, account ID, staff ID and password. Update any legacy staff without IDs.
4. Under Company workspace, a Citizen or Driver can report a landmark. Attach destination B if appropriate. A pin is shared with authorized reviewers. The original Reports form sends approved Citizen, Driver and owner observations to this workspace with an FREP ID. Without active membership it uses browser-only practice. Previously listed FREP reports can be transferred explicitly. Team submissions support pins and text. Demo attachments stay in this browser. No live dispatch occurs. For training use the browser demo instead of storing test reports.
5. Field Crew claims an inspection, accepts it, records arrival, then enters observations and chooses Field verified or Disputed. Dispatcher reviews the decision and may request reinspection. Disputed reports may be rejected. Commander reviews dispatch verification.
6. General incidents go to the assigned crew for completion. Fleet incidents require Safety Officer and Fleet Manager decisions first. Bus incidents require Transport Officer proposal, District Officer approval and Depot Manager activation before field work. Admin or Company Admin confirms general and fleet closure. Government Admin confirms reopening for bus incidents. Staff may request a recheck where offered. A reporter cannot review their own case. Assign different accounts to each function before starting.
7. Members see status changes on refresh or after an idle interval. Citizens and drivers see their own cases. Staff see team reports. Exported copies remain outside the workspace. Do not save personal or medical information.
8. Emergency contacts come from linked hospital sites. Nearby search sends the selected pin to Overpass on request. Emergency tags may be missing or outdated. No current bed count is inferred from total hospital capacity.

## Scope and accountability

| Role | Allowed actions |
|---|---|
| Company Admin | Manage membership and vehicles, review team reports, export and see recent activity |
| Fleet Manager and Safety Officer | Read team reports, submit, review others' cases and export |
| Driver | Submit a report and view their own reports |
| Applicant | See request status and cancel |

One reviewer cannot close their own report. A resolved team report is not an official road clearance. There is no GPS fleet tracking or verified dispatch in this workspace.

The pilot has a 50-person limit including pending requests, 250 reports per workspace and the 100 most recent activity entries. This is not an immutable audit log. Refresh to see changes. Updates also refresh on tab focus. Only an empty workspace with no other members or reports can be closed in the UI. There is no automated archiving, account recovery, billing or guaranteed uptime. Use non-sensitive exercise data during evaluation.

## Suggested first customer trial

Start with one consenting fleet operator, distinct staff for each verification and closure stage and three to five participating drivers. Run one week of exercises before considering an operational pilot. Record submission failures, median reporting-to-review time, number of duplicate reports, unresolved cases and time spent reviewing. Ask whether the operator would pay for a second trial. The trial has no measured outcomes or committed customer yet.

## Before a paid rollout

- Verify employer identity, establish account recovery and MFA, and implement distributed rate limits and deletion/retention workflows.
- Move from private Blob documents to a transactional datastore with tenant isolation, backups and tested restores. Membership changes currently span separate documents. If interrupted, refresh before retrying.
- Arrange provider permissions, coverage checks and field validation before offering live closure, emergency dispatch or bed availability claims.
- Agree on commercial terms, privacy responsibilities, pilot support and billing with the customer.
- Re-run node --test tests/business.test.mjs, node frontend/tests/verify_report_utils.mjs, PYTHONPATH=backend python -m pytest -q tests backend/tests and npm run build from the repository root.

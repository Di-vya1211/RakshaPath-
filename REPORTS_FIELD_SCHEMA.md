# `/reports/field` and Timeline API Schema — Live `2bc1e1d` vs PR #8 (`907a1a3`)

> **No secrets, tokens, or personal data.**  
> Live Render URL: `https://rakshapath-backend-l6ka.onrender.com` (commit `2bc1e1d`, branch `feature/backend`).  
> PR #8 URL: `https://github.com/Di-vya1211/RakshaPath-/pull/8` (commit `907a1a3`, branch `feature/road-status` → `develop`).

---

## 1. `POST /reports/field` — Submit Field or Citizen Report

- **Content-Type:** `multipart/form-data`
- **Rate limit:** `field_report` (`40` requests) — returns `429` when exceeded
- **Authentication:** `Authorization: Bearer <jwt>` (`get_optional_user`)
  - **Live `2bc1e1d`:** Optional for all `report_type` values. Anonymous submissions with any `report_type` get `reporter_role="field_crew"` and `reporter_id=reporter_callsign`. Authenticated users submitting `report_type != "citizen_observation"` must have role in `("field_crew", "dispatcher", "commander", "admin")` (`403` otherwise).
  - **PR #8 (`907a1a3`):** Optional **only** for `report_type == "citizen_observation"`. Anonymous submissions for any other `report_type` return **`401`**. Anonymous `citizen_observation` forces `reporter_role="citizen"`, `reporter_id="guest-anon"`, `reporter_callsign="GUEST"`. Authenticated non-staff submitting crew reports return `403`.

### Form Fields

| Field | Type | Default | Live `2bc1e1d` | PR #8 (`907a1a3`) |
| --- | --- | --- | --- | --- |
| `region_id` | `str` | `prayagraj` (`2bc1e1d`) / `None` (PR #8) | Optional; defaults silently to `"prayagraj"`. | Optional; **never defaults to `"prayagraj"`**. Resolved strictly from GPS (NH107 250 m corridor → `"rudraprayag"`, then single unambiguous configured region bbox). Mismatch between sent `region_id` and GPS returns `422`. Authenticated retries reuse the saved report's `region_id`. |
| `reporter_callsign` | `str` | `"CREW-01"` | Optional; used as `reporter_callsign` (and `reporter_id` when anonymous). | Optional when authenticated; forced to `"GUEST"` when anonymous. |
| `report_type` | `str` | `"road_hazard"` | Optional (`"citizen_observation"`, `"road_hazard"`, `"fleet"`, `"bus"`, etc.). | Optional; any value other than `"citizen_observation"` requires authentication (`401`) and staff role (`403`). |
| `hazard_type` | `str` | `"flooded_road"` | Optional. | Optional. |
| `lat` | `float` | `None` | Required unless `u_node` + `v_node` are both provided or `client_report_id` matches any existing row globally. | **Required** unless retrying an existing `(client_report_id, reporter_id)` belonging to the **same authenticated user**. `u_node` + `v_node` alone no longer bypasses GPS. |
| `lon` | `float` | `None` | Same rule as `lat`. | Same rule as `lat`. |
| `u_node` | `str` | `None` | Optional. | Optional. |
| `v_node` | `str` | `None` | Optional. | Optional. |
| `water_depth_cm` | `float` | `None` | Optional. Stored as reported (never sets `label_verified=1`). | Optional. Stored as reported (never sets `label_verified=1`). |
| `vehicle_accessibility` | `str` | `"impassable"` | Optional. | Optional. |
| `severity` | `int` | `3` | Optional; clamped to `1..5`. | Optional; clamped to `1..5`. |
| `description` | `str` | `""` | Optional. | Optional. |
| `client_report_id` | `str` | `None` | Optional; deduplicated **globally** across all reporters. | Optional; deduplicated per **`(client_report_id, reporter_id)`** for **authenticated** reporters only. Anonymous retries are never matched against existing rows. |
| `reported_at` | `str` | `None` | Optional ISO-8601 timestamp. | Optional ISO-8601 timestamp. |
| `photo` | `UploadFile` | `None` | Optional image upload (`validate_and_save_upload(..., kind="photo")`). | Same. |
| `voice_note` | `UploadFile` | `None` | Optional audio upload (`validate_and_save_upload(..., kind="audio")`). | Same. |

### Success Response (`200 OK`)

```json
{
  "success": true,
  "report": {
    "id": "FREP-XXXXXXXX",
    "client_report_id": "CLIENT-ID-OR-NULL",
    "region_id": "rudraprayag",
    "reporter_id": "user-id-or-guest-anon",
    "reporter_callsign": "CALLSIGN",
    "reporter_role": "citizen",
    "report_type": "citizen_observation",
    "hazard_type": "flooded_road",
    "u_node": null,
    "v_node": null,
    "lat": 30.5562,
    "lon": 79.0268,
    "water_depth_cm": 15.0,
    "vehicle_accessibility": "impassable",
    "severity": 2,
    "description": "...",
    "photo_path": null,
    "voice_note_path": null,
    "verification_status": "pending",
    "data_origin": "live",
    "created_at": "2026-12-30T17:15:00.992838+00:00",
    "verification_checks": {
      "location_consistent": true,
      "gps_valid": true,
      "timestamp_valid": true,
      "is_potential_duplicate": false,
      "nearby_confirmations": 0,
      "recommended_stage": "submitted",
      "action": "Field verification",
      "review_flags": []
    },
    "workflow_stage": "Reported",
    "track": "standard",
    "assigned_to_user_id": "<assigned-user-id>",
    "assigned_to_role": "field_crew",
    "linked_incident_id": "INC-REP-XXXXXXXX"
  }
}
```

### Error Responses

| Status | Live `2bc1e1d` | PR #8 (`907a1a3`) |
| --- | --- | --- |
| `401` | Not returned for anonymous crew reports (bug fixed in PR #8). | Anonymous request with `report_type != "citizen_observation"`. |
| `403` | Authenticated non-staff submitting `report_type != "citizen_observation"`. | Same. |
| `422` | Missing both `(lat, lon)` and `(u_node, v_node)` on non-duplicate report. | Missing `(lat, lon)` on non-retry (message states report was **not** submitted and to call `112` if in danger); unresolvable or overlapping GPS region; sent `region_id` disagrees with GPS. |
| `429` | Rate limit exceeded (`field_report`: 40). | Same. |
| `503` | Not returned on workflow init failure (warning logged, `200` returned). | Workflow initialization/assignment failure (e.g. no active `rudraprayag` staff user). Newly inserted report row is rolled back via `delete_field_report()`; replay of an existing unassigned row repairs assignment without duplicating. |

---

## 2. `GET /reports/field` — List Field Reports

- **Authentication:** Optional (`get_optional_user`).
- **Query params:**
  - `region_id` (`Optional[str]`, default `None`)
  - `status` (`Optional[str]`, default `None`)
  - `limit` (`int`, `1..500`, default `100`)
- **Response (`200 OK`):** `{ "success": true, "reports": [ ... ] }`
- **Privacy masking (both `2bc1e1d` and PR #8):** For viewers who are neither the report owner (`reporter_id == sub`) nor in `_REPORT_STAFF_ROLES`:
  - `lat` and `lon` rounded to 2 decimal places; `gps_precision: "area_masked"`
  - `reporter_id: "redacted"`, `reporter_callsign: "Citizen"`
  - `description: null`, `photo_path: null`, `voice_note_path: null`, `verification_notes: null`
  - `client_report_id` removed

---

## 3. `GET /api/v1/workflow/reports/{report_id}/timeline` — Report Timeline

- **Authentication:** **Required** (`Authorization: Bearer <jwt>` via `get_current_user`; `401` if missing/invalid).
- **Authorization differences:**
  - **Live `2bc1e1d`:** Allows report owner (`reporter_id == sub`) **or** any role in the 11-role `staff_roles` set regardless of region.
  - **PR #8 (`907a1a3`, `can_view_report_timeline`):** Allows only:
    1. Report owner (`reporter_id == sub`),
    2. Global roles (`admin`, `gov_admin`),
    3. Assigned user (`assigned_to_user_id == sub`), or
    4. Command/gov roles (`dispatcher`, `commander`, `district_officer`, `transport_officer`, `depot_manager`, `safety_officer`, `fleet_manager`, `company_admin`) **only when `jurisdiction_id` is non-NULL and matches `report.region_id`**.
    - Non-admin staff with `jurisdiction_id = NULL` or a different region receive **`403`**.

### Response (`200 OK`)

```json
{
  "success": true,
  "report_id": "FREP-XXXXXXXX",
  "current_stage": "Reported",
  "track": "standard",
  "assigned_to_user_id": "<assigned-user-id>",
  "assigned_to_role": "field_crew",
  "next_owner_role": "field_crew",
  "next_owner_label": "Field Crew",
  "allowed_decisions": [],
  "history": [
    {
      "id": "WFH-XXXXXXXXXX",
      "report_id": "FREP-XXXXXXXX",
      "from_status": null,
      "to_status": "Reported",
      "actor_id": "<actor-id>",
      "actor_role": "citizen",
      "assigned_to_user_id": "<assigned-user-id>",
      "assigned_to_role": "field_crew",
      "note": "Report submitted (standard track) and auto-assigned to Field Crew.",
      "track": "standard",
      "created_at": "2026-12-30T17:15:09.959349+00:00"
    }
  ]
}
```

### Error Responses

| Status | Reason |
| --- | --- |
| `401` | Missing or invalid Bearer token. |
| `403` | Viewer is not authorized for this report (or in PR #8, lacks matching non-NULL `jurisdiction_id`). |
| `404` | Report ID does not exist. |

---

## 4. Summary of Breaking / Notable Differences (`2bc1e1d` → PR #8)

1. **`region_id` default removed:** Callers omitting `region_id` must send GPS inside a configured region or the NH107 250 m corridor; otherwise `422`.
2. **Anonymous crew reports blocked:** Must send `report_type=citizen_observation` if unauthenticated (`401` otherwise).
3. **Anonymous identity fixed:** No longer recorded as `reporter_role="field_crew"`.
4. **Per-reporter `client_report_id` deduplication:** Requires authentication; prevents cross-user report leakage.
5. **Atomic workflow initialization:** Returns `503` instead of silently succeeding with `200` when assignment fails.
6. **Regional timeline & queue isolation:** Non-admin staff with `jurisdiction_id = NULL` or mismatched region receive `403`.

# Road Segment Status API Proposal (for M3)

Endpoint needed by the **"Is my road safe?"** screen (`#/road-status`) for the **Guptkashi – Sonprayag – Gaurikund** corridor.

## Endpoint

`GET /api/v1/roads/segments?corridor_id=guptkashi-sonprayag-gaurikund`

## Response (`200 OK`)

```json
{
  "corridor_id": "guptkashi-sonprayag-gaurikund",
  "corridor_name": "Guptkashi – Sonprayag – Gaurikund",
  "data_origin": "live",
  "generated_at": "2026-12-28T09:20:00Z",
  "segments": [
    {
      "segment_id": "UK-GUP-SON",
      "from_name": "Guptkashi",
      "to_name": "Sonprayag",
      "status": "caution",
      "source_id": "bro_mountain",
      "source_name": "BRO / District Admin",
      "source_type": "official",
      "updated_at": "2026-12-28T08:45:00Z",
      "expires_at": "2026-12-28T10:45:00Z",
      "note_en": "Single-lane clearance near Sitapur.",
      "note_hi": "सीतापुर के पास एक-लेन आवागमन।"
    },
    {
      "segment_id": "UK-SON-GAU",
      "from_name": "Sonprayag",
      "to_name": "Gaurikund",
      "status": "unknown",
      "source_id": null,
      "source_name": null,
      "source_type": null,
      "updated_at": null,
      "expires_at": null,
      "note_en": null,
      "note_hi": null
    }
  ]
}
```

## Field Rules

| Field | Required | Notes |
| --- | --- | --- |
| `segment_id` | Yes | Stable segment ID (`UK-GUP-SON`, `UK-SON-GAU`). |
| `from_name`, `to_name` | Yes | Display endpoints. |
| `status` | Yes | Enum: `open`, `caution`, `closed`, or `unknown`. Any other value is treated as `unknown`. |
| `source_id`, `source_name` | No | Provenance (e.g., `bro_mountain`, `official_road_closure`, `field_verification`, `citizen_report`). |
| `source_type` | No | `official`, `field_crew`, or `citizen`. |
| `updated_at` | No | ISO-8601 UTC timestamp. Missing, invalid, or **future** timestamps resolve to `unknown`. |
| `expires_at` | No | ISO-8601 UTC expiry timestamp. If omitted, frontend applies a **2-hour default expiry** (`DEFAULT_SEGMENT_EXPIRY_MS`). Expired records always resolve to `unknown` (never stay `open`). |
| `note_en`, `note_hi` | No | Optional short advisory notes in English and Devanagari Hindi. |

## Safety Constraints

- **Default to `unknown`:** Never return `open` when there is no recent verified report.
- **No silent reopening:** Expired `open`, `caution`, or `closed` statuses must expire to `unknown`.
- **No rainfall-driven status:** Do not derive `status` from rainfall or weather estimates.
- **Error / offline fallback:** If this endpoint returns non-2xx or is unreachable, the UI displays all segments as `unknown`.

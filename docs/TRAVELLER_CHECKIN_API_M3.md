# Proposed M3 API Shape: Traveller Safe / Need Help Check-in

The frontend (`feature/navigation`) currently reuses the existing stub endpoint `POST /api/v1/mountain/checkin` (`backend/raksh_path/core/domain_modules.py`, currently in-memory only).

## Current gaps in `record_trek_checkin`
1. In-memory `_TREK_CHECKINS` dict — lost on restart.
2. Ignores `safety_status` (`"safe"` | `"need_help"`), `note`, `recorded_at`, and `client_event_id`.
3. Does not persist or notify anyone; has no `GET` endpoint or deduplication on `client_event_id`.

## Proposed request (`POST /api/v1/mountain/checkin`)

```json
{
  "trail_id": "guptkashi-sonprayag-gaurikund",
  "safety_status": "safe | need_help",
  "lat": 30.65123,
  "lon": 79.02123,
  "note": "Optional traveller note (max 240 chars)",
  "recorded_at": "2026-12-28T09:15:00.000Z",
  "client_event_id": "CHK-1766913300000-ab12cd"
}
```

## Proposed response (`200 OK`)

```json
{
  "success": true,
  "checkin": {
    "checkin_id": "TRKCHK-A1B2C3D4",
    "client_event_id": "CHK-1766913300000-ab12cd",
    "trail_id": "guptkashi-sonprayag-gaurikund",
    "safety_status": "need_help",
    "recorded_at": "2026-12-28T09:15:00.000Z",
    "received_at": "2026-12-28T10:02:11.000Z",
    "status": "received_not_dispatched",
    "persisted": true,
    "contacts_notified": false,
    "emergency_service_notified": false
  }
}
```

## Requested guarantees
- **Deduplicate** retries using `client_event_id` and preserve the traveller's original `recorded_at` timestamp (do not overwrite with server clock).
- **Persist** check-ins in the database so they survive server restarts.
- Return `contacts_notified: false` and `emergency_service_notified: false` unless an authorized notification/dispatch adapter actually confirms delivery.
- Add an authenticated `GET /api/v1/mountain/checkins?trail_id=...` endpoint for command/ops follow-up.

## Frontend safeguard in place
Until M3 confirms persistence and follow-up, the UI displays:
> "Received by server. No person or emergency service has been notified."
And for **Need Help**, **`Call 112`** is always displayed first.

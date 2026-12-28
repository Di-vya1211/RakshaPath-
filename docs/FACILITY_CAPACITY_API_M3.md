# Proposed M3 API Shape: Hospitals, Shelters & Bed Availability

The frontend (`feature/navigation`) enforces strict staleness and verification rules so unverified or old counts always render as **Unknown** and never as **Available**:

- **Hospital bed counts expiry:** `1 hour` (`HOSPITAL_BED_MAX_AGE_MS`)
- **Shelter capacity expiry:** `6 hours` (`SHELTER_CAPACITY_MAX_AGE_MS`)
- **Missing, invalid, future, or expired timestamp:** treated as `Unknown`
- **Phone numbers:** only numbers with `phone_verified: true` (or official helplines `112`, `108`, `1078`, `1070`, `1077`) show a direct Call button; unverified numbers are labelled **Unverified**.

## 1. `GET /hospitals?region_id={region_id}`

Merge HMIS or persisted `verification_and_care` hospital capacity records into the directory response. Return `null` (not seed numbers) when capacity is unverified or expired.

```json
{
  "success": true,
  "hospitals": [
    {
      "id": "UP_KGMU_LKO",
      "name": "KGMU Trauma Centre",
      "district": "Lucknow",
      "lat": 26.869,
      "lon": 80.916,
      "phone": "0522-2258880",
      "phone_verified": false,
      "bed_availability_verified": false,
      "bed_availability_source": "demonstration_seed | authorized_hmis | hospital_manual_entry",
      "source_label": "DEMO seed (not live) | UP HMIS | Verified hospital desk",
      "last_verified_at": "2026-12-28T11:30:00Z",
      "expires_at": "2026-12-28T12:30:00Z",
      "beds_trauma_avail": null,
      "beds_icu_avail": null,
      "beds_general_avail": null,
      "ambulance_available": null,
      "ed_status": "unknown | operational | diverted | closed",
      "data_origin": "demo | live"
    }
  ]
}
```

> **Note:** `backend/raksh_path/core/verification_and_care.py` currently stores `_HOSPITAL_CAPACITIES` in memory with a 6-hour TTL. Please persist it in the database and reduce the bed availability TTL to **1 hour**.

## 2. `GET /shelters?region_id={region_id}`

Include explicit verification flags, source metadata, phone verification, and timestamps.

```json
{
  "success": true,
  "shelters": [
    {
      "id": "SHL-LKO-01",
      "name": "Ekana Disaster Relief & Evacuation Hub",
      "district": "Lucknow",
      "lat": 26.808,
      "lon": 81.015,
      "contact": "0522-2620100",
      "phone_verified": false,
      "is_live_verified": false,
      "source": "district_registry | demonstration_seed",
      "source_label": "District Control Room registry | DEMO seed (not live)",
      "updated_at": "2026-12-28T09:00:00Z",
      "expires_at": "2026-12-28T15:00:00Z",
      "status": "unknown | open | limited | full | closed",
      "capacity_total": null,
      "capacity_available": null,
      "data_origin": "demo | live"
    }
  ]
}
```

## Notes for M3
- Preserve `0` as integer `0` (zero beds/spaces left is valid, not `null`).
- Never return demo/seed capacity numbers with `bed_availability_verified: true` or `is_live_verified: true`.
- Always return ISO-8601 UTC timestamps (`Z` suffix) for `last_verified_at`, `updated_at`, and `expires_at`.

"""Read-only segment review for trusted, server-normalized evidence.
Never expose the evidence input directly to a public client. Authenticate sources,
resolve cancellations and map records to road IDs upstream. No dispatch or routing.
"""
import asyncio
import json
import sys
from datetime import datetime, timezone

import httpx

from raksh_path.core.feature_engineering import fetch_features
from raksh_path.core.hazard_schema import FRESHNESS_LIMITS_SECONDS
from raksh_path.core.risk_classifier import classify_segment_risk

SOURCES = {
    "closure": {"official_road_closure"},
    "report": {"citizen_report", "field_verification"},
    "caution": {"imd_weather", "ndma_sachet", "incois_coastal", "gsi_landslide", "bro_mountain"},
    "checked_clear": {"field_verification"},
}


def _timestamp(value):
    if not isinstance(value, str):
        raise ValueError("Time must include an offset")
    t = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if t.utcoffset() is None:
        raise ValueError("Missing timezone")
    return t


def review_segment(segment_id, records, *, now=None):
    """Use already-authorized events for one unique road ID. Never infer clear from silence."""
    now = now or datetime.now(timezone.utc)
    if not isinstance(segment_id, str) or not segment_id.strip() or now.utcoffset() is None:
        raise ValueError("Expected a segment ID and timezone-aware timestamp")
    active = set()
    issues = set()
    for item in records:
        if not isinstance(item, dict) or not item.get("segment_id"):
            issues.add("missing_segment")
            continue
        if item["segment_id"] != segment_id:
            continue
        try:
            kind, source = item["kind"], item["source_id"]
            if item.get("is_synthetic") is not False or source not in SOURCES[kind]:
                issues.add("unsupported_or_synthetic")
                continue
            observed = _timestamp(item["observed_at"])
            expires = _timestamp(item["expires_at"])
            age = (now - observed).total_seconds()
            if not (0 <= age < FRESHNESS_LIMITS_SECONDS[source] and now < expires):
                issues.add("stale_or_invalid_" + kind)
                continue
            active.add(kind)
        except (KeyError, TypeError, ValueError, OverflowError):
            issues.add("invalid_record")
    alert = bool(active & {"closure", "report", "caution"})
    covered = "checked_clear" in active and not issues
    result = classify_segment_risk(
        {"official_closure": "closure" in active, "community_reported": "report" in active},
        has_recent_coverage=alert or covered,
        weather_caution="caution" in active,
    )
    return dict(result, segment_id=segment_id, active_evidence=sorted(active),
                review_flags=sorted(issues), prediction=None)


async def inspect_point(lat, lon):
    # A GPS point alone does not identify a road segment or supply field coverage.
    context = await fetch_features(lat, lon)
    review = review_segment("unmapped", [])
    return dict(context, segment_id=None, risk_category=review["risk_category"],
                reason="No linked road evidence. Weather and terrain alone cannot verify access.")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit("Usage: python -m raksh_path.core.segment_review LAT LON")
    try:
        data = asyncio.run(inspect_point(float(sys.argv[1]), float(sys.argv[2])))
    except (httpx.HTTPError, ValueError, KeyError, TypeError, IndexError, OverflowError):
        print(json.dumps({"risk_category":"GREY", "prediction":None,
                          "reason":"Feature lookup unavailable or invalid coordinates"}))
        sys.exit(1)
    print(json.dumps(data, indent=2))

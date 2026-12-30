"""Scenario previews only. Verified reports stay in their own workflow."""
import uuid
from datetime import datetime, timezone
from typing import Dict, Any, List, Optional

from raksh_path.core.routing import router, get_scenario_conditions_at_time
from raksh_path.core.flood_model import flood_model
from raksh_path.core.operating_mode import mode_manager
from raksh_path.db.database import get_sensor_observations, get_field_reports


def evaluate_predictive_route_alerts(
    region_id: str = "prayagraj",
    vehicle_class: str = "ambulance",
    scenario_id: str = "heavy_monsoon",
    current_hour: float = 0.0,
) -> Dict[str, Any]:
    mode = mode_manager.mode
    if mode not in ("simulation", "hybrid"):
        return {
            "region_id": region_id, "mode": mode,
            "data_sufficiency": "insufficient",
            "reason": "No validated live road flood model. Road conditions unknown.",
            "data_sources_used": [], "alerts": [], "alerts_count": 0,
            "generated_at": datetime.now(timezone.utc).isoformat(),
        }

    if router.region_id != region_id:
        router.switch_region(region_id)

    include_synth = mode_manager.allows_synthetic()
    sensor_obs = get_sensor_observations(
        region_id=region_id,
        include_synthetic=include_synth,
        limit=30,
    )
    verified_reports = get_field_reports(region_id=region_id, status_filter="verified", limit=30)

    # Determine environmental drivers strictly from mode-appropriate sources
    live_rain_obs = [o for o in sensor_obs if o.get("rainfall_mm_h") is not None and not o.get("is_synthetic")]
    future_hour = min(6.0, current_hour + 2.0)
    rain_1h, accum_3h, surge_m = get_scenario_conditions_at_time(scenario_id, future_hour)
    if live_rain_obs:
        rain_1h = max(rain_1h, float(live_rain_obs[0]["rainfall_mm_h"]))
    data_sources_used = [
        f"Scenario Forecast ({scenario_id} T+2h)",
        "Synthetic training data (LightGBM)",
        f"Sensor Observations ({len(sensor_obs)})",
        f"Verified Field Reports ({len(verified_reports)})",
    ]

    G = router.G
    alerts: List[Dict[str, Any]] = []
    seen_corridors = set()

    vulnerable_edges = []

    for u, v, k, attrs in G.edges(keys=True, data=True):
        depth_m, flood_prob = flood_model.predict_edge_flood(
            edge_attrs=attrs,
            rainfall_1h_mm=rain_1h,
            rainfall_3h_accum_mm=accum_3h,
            river_surge_m=surge_m,
        )
        if flood_prob >= 0.65 or depth_m >= 0.30 or attrs.get("is_blocked_by_report", False):
            vulnerable_edges.append((u, v, attrs, depth_m, flood_prob))

    # Sort highest risk first
    vulnerable_edges.sort(key=lambda x: x[3], reverse=True)

    for u, v, attrs, depth_m, flood_prob in vulnerable_edges:
        corridor_name = attrs.get("name", f"{u} - {v}")
        if corridor_name in seen_corridors:
            continue
        seen_corridors.add(corridor_name)

        risk_cat = "CRITICAL" if depth_m >= 0.45 or attrs.get("is_blocked_by_report") else "HIGH"
        supporting = [
            f"Predicted inundation depth: {round(depth_m * 100, 1)} cm (Model flood prob: {round(flood_prob * 100, 1)}%)",
            f"Segment HAND: {attrs.get('hand_m', 'N/A')} m, Elevation: {attrs.get('elevation_m', 'N/A')} m",
            f"Forecast rainfall: {round(rain_1h, 1)} mm/h (3h accum {round(accum_3h, 1)} mm), river surge +{round(surge_m, 2)} m",
        ]
        if attrs.get("is_blocked_by_report"):
            supporting.append("Verified ground crew/citizen obstruction report active on corridor.")
        if any(o.get("abnormal_change") for o in sensor_obs):
            supporting.append("Abnormal rate-of-rise detected by regional water-level sensor.")

        alerts.append({
            "alert_id": f"PRA-{uuid.uuid4().hex[:8].upper()}",
            "version": 1,
            "evidence_tier": "scenario_preview",
            "map_label": "Demo only / Simulated risk",
            "affected_corridor": corridor_name,
            "u_node": u,
            "v_node": v,
            "risk_category": risk_cat,
            "prediction_window": "Next 2 hours",
            "probability_pct": round(min(98.0, flood_prob * 100.0), 1),
            "predicted_depth_cm": round(depth_m * 100.0, 1),
            "summary": f"Demo only. {risk_cat.title()} probability of road disruption in '{corridor_name}' within the next two hours.",
            "supporting_observations": supporting,
            "model_uncertainty": {
                "uncertainty_pct": None,
                "model_version": "flood_lightgbm_v2.1",
                "note": "Scenario output. No calibrated real-world uncertainty.",
            },
            "recommended_alternative_route": None,
            "is_synthetic": True,
        })
        if len(alerts) >= 6:
            break

    return {
        "region_id": region_id,
        "mode": mode_manager.mode,
        "data_sufficiency": "demo_only",
        "is_synthetic": True,
        "data_sources_used": data_sources_used,
        "alerts_count": len(alerts),
        "alerts": alerts,
        "generated_at": datetime.now(timezone.utc).isoformat(),
    }

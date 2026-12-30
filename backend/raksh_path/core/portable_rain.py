"""Numeric, finite inputs only. Output is raw daily rainfall before API clipping."""
import math


def validate(doc):
    if doc["format"] != "rakshapath-rain-numeric-v1":
        raise ValueError("Unknown model format")
    features = doc["features"]
    if len(features) != 14 or len(set(features)) != 14 or not all(isinstance(k,str) for k in features):
        raise ValueError("Invalid schema")
    if not math.isfinite(doc["baseline"]) or not 1 <= len(doc["trees"]) <= 500:
        raise ValueError("Invalid ensemble")
    for tree in doc["trees"]:
        if not 1 <= len(tree) <= 1024:
            raise ValueError("Invalid tree")
        for i, row in enumerate(tree):
            if len(row) == 1 and math.isfinite(row[0]):
                continue
            if len(row) != 4:
                raise ValueError("Invalid node")
            j, cut, left, right = row
            if (type(j) is not int or not 0 <= j < 14 or not math.isfinite(cut)
                    or not all(type(n) is int and i < n < len(tree) for n in (left,right))):
                raise ValueError("Invalid split")
    return doc


def raw_prediction(doc, values):
    """Pass a previously validated document and a dictionary of numeric features."""
    if values.keys() != set(doc["features"]):
        raise ValueError("Incorrect features")
    x = [values[k] for k in doc["features"]]
    if any(type(v) not in (float,int) or not math.isfinite(v) for v in x):
        raise ValueError("Expected finite numeric inputs")
    total = doc["baseline"]
    for tree in doc["trees"]:
        row = tree[0]
        while len(row) == 4:
            j, cut, left, right = row
            row = tree[left if x[j] <= cut else right]
        total += row[0]
    if not math.isfinite(total):
        raise ValueError("Invalid estimate")
    return total


def load_local():
    """Load the Step 16 JSON artifact once per API process. Never load pickle here."""
    import json
    from pathlib import Path
    path = Path(__file__).resolve().parents[2] / "ml/models/rain_research_v1/rain_portable_v1.json"
    doc = validate(json.loads(path.read_text(encoding="utf-8")))
    expected = set(("rain_sum_lag1 precipitation_sum_lag1 temperature_2m_min_lag1 "
                    "temperature_2m_max_lag1 wind_speed_10m_max_lag1 rain_prev_3d_mm "
                    "rain_prev_7d_mm rain_prev_14d_mm rain_peak_prev_7d_mm elevation_m "
                    "slope_deg local_relief_m season_sin season_cos").split())
    if set(doc["features"]) != expected or len(doc["trees"]) != 100:
        raise ValueError("Expected Step 16 model with 14 features and 100 trees")
    raw_prediction(doc, dict.fromkeys(expected, 0.0))
    return doc


def estimate(doc, data, lat, lon):
    raw = raw_prediction(doc, data["features"])
    return dict(status="available", latitude=lat, longitude=lon, date_ist=data["date_ist"],
                daily_rain_estimate_mm=round(max(0.0, raw), 3), clipped_to_zero=raw < 0,
                source=data["source"], model="rain_research_v1", inference_backend="portable_json",
                scope="Research estimate for the entire IST calendar day using prior days. No flood or road assessment.")

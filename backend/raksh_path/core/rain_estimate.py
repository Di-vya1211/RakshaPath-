"""Offline research model + GPS-based feature lookup. No routing or alert decisions."""
import argparse
import asyncio
import json
import math
from datetime import datetime
from pathlib import Path

import httpx
import joblib
import pandas as pd
import sklearn

from raksh_path.core.feature_engineering import IST, fetch_features, number

ARTIFACTS = Path(__file__).resolve().parents[2] / "ml/models/rain_research_v1"


def load_local():
    # Load only the trusted model generated locally by save_rain_model.py.
    meta = json.loads((ARTIFACTS / "metrics.json").read_text(encoding="utf-8"))
    if meta["sklearn"] != sklearn.__version__ or meta["reload_check"] != "PASS":
        raise ValueError("Use the same environment as save_rain_model.py")
    model = joblib.load(ARTIFACTS / "rain_model.joblib")
    if list(model.feature_names_in_) != meta["features"] or len(meta["features"]) != 14:
        raise ValueError("Saved feature schema mismatch")
    return model


def estimate(model, data, lat, lon):
    names = list(model.feature_names_in_)
    values = data["features"]
    if len(names) != 14 or set(names) != set(values):
        raise ValueError("Feature names mismatch")
    frame = pd.DataFrame([[number(values[n]) for n in names]], columns=names)
    raw = float(model.predict(frame)[0])
    if not math.isfinite(raw):
        raise ValueError("Non-finite model output")
    return dict(status="available", latitude=lat, longitude=lon, date_ist=data["date_ist"],
                daily_rain_estimate_mm=round(max(0.0, raw), 3), clipped_to_zero=raw < 0,
                source=data["source"], model="rain_research_v1",
                scope="Research estimate for the entire IST calendar day using prior days. No flood or road assessment.")


async def predict_point(lat, lon):
    number(lat, -89, 89)
    number(lon, -179, 179)
    model = load_local()
    data = await fetch_features(lat, lon)
    if data["date_ist"] != datetime.now(IST).date().isoformat():
        raise ValueError("Date mismatch, retry")
    return estimate(model, data, lat, lon)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("lat", type=float)
    parser.add_argument("lon", type=float)
    args = parser.parse_args()
    try:
        print(json.dumps(asyncio.run(predict_point(args.lat, args.lon)), indent=2))
    except (OSError, httpx.HTTPError, ValueError, KeyError, IndexError, TypeError,
            AttributeError, EOFError, OverflowError) as exc:
        print(json.dumps(dict(status="unavailable", daily_rain_estimate_mm=None,
                              reason=type(exc).__name__, detail=str(exc) if isinstance(exc, ValueError)
                              else "Check local model files and weather connection")))
        raise SystemExit(1)

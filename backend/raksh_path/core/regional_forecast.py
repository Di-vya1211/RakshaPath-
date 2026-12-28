"""Research CLI. Forecast context only. Sends coordinates to Open-Meteo.
Weather https://open-meteo.com/en/docs
Marine https://open-meteo.com/en/docs/marine-weather-api
"""
import argparse
import asyncio
import json
import math
from datetime import datetime, timedelta, timezone

import httpx

from raksh_path.core.feature_engineering import IST, WEATHER, number, fetch_features

MARINE = "https://marine-api.open-meteo.com/v1/marine"
WEATHER_FIELDS = {"precipitation": "mm", "snowfall": "cm",
                  "wind_speed_10m": "km/h", "wind_gusts_10m": "km/h"}
WAVE_FIELDS = {"wave_height": "m"}


def window(now):
    if now.utcoffset() is None:
        raise ValueError("Timezone required")
    utc = now.astimezone(timezone.utc)
    start = utc.replace(minute=0, second=0, microsecond=0)
    if start < utc:
        start += timedelta(hours=1)
    return start, [start + timedelta(hours=i) for i in range(1, 7)]


def parse(data, hours, lat, lon, marine):
    fields = WAVE_FIELDS if marine else WEATHER_FIELDS
    if data["utc_offset_seconds"] != 0:
        raise ValueError("Expected UTC")
    a = number(data["latitude"], -90, 90)
    b = number(data["longitude"], -180, 180)
    rad = math.radians
    h = (math.sin(rad(a-lat)/2)**2 +
         math.cos(rad(a))*math.cos(rad(lat))*math.sin(rad(b-lon)/2)**2)
    distance = 12742 * math.asin(math.sqrt(min(h, 1)))
    # Pilot grid mismatch filter only. Proximity cannot prove coastal coverage.
    if distance > 40:
        raise ValueError("Forecast grid more than 40 km away")
    hourly = data["hourly"]
    times = hourly["time"]
    if not isinstance(times, list) or len(times) != len(set(times)):
        raise ValueError("Invalid or duplicate times")
    indices = [times.index(t.strftime("%Y-%m-%dT%H:%M")) for t in hours]
    if indices != list(range(indices[0], indices[0]+6)):
        raise ValueError("Incomplete window")
    values = {}
    for k, unit in fields.items():
        series = hourly[k]
        if (data["hourly_units"][k] != unit or not isinstance(series, list)
                or len(series) != len(times)):
            raise ValueError("Unexpected units or array length")
        values[k] = [number(series[i], 0) for i in indices]
    result = dict(status="available", grid_lat=a, grid_lon=b, grid_km=round(distance, 2))
    if marine:
        result.update(peak_sampled_significant_wave_m=max(values["wave_height"]))
    else:
        result.update(precipitation_mm=round(math.fsum(values["precipitation"]), 3),
                      snowfall_cm=round(math.fsum(values["snowfall"]), 3),
                      peak_sampled_wind_kmh=max(values["wind_speed_10m"]),
                      peak_gust_kmh=max(values["wind_gusts_10m"]))
    return result


async def _part(name, client, lat, lon, hours):
    try:
        if name == "terrain":
            context = await fetch_features(lat, lon)
            return dict(status="available", source=context["source"],
                        **{k: context["features"][k] for k in
                           ("elevation_m", "slope_deg", "local_relief_m")})
        marine = name == "marine"
        params = dict(latitude=lat, longitude=lon, timezone="GMT", forecast_days=2,
                      hourly=",".join(WAVE_FIELDS if marine else WEATHER_FIELDS))
        if marine:
            params["cell_selection"] = "sea"
        response = await client.get(MARINE if marine else WEATHER, params=params)
        response.raise_for_status()
        return parse(response.json(), hours, lat, lon, marine)
    except httpx.HTTPStatusError as exc:
        return dict(status="unavailable", reason=f"HTTP {exc.response.status_code}")
    except httpx.HTTPError:
        return dict(status="unavailable", reason="Network error")
    except (ValueError, KeyError, IndexError, TypeError, AttributeError, OverflowError):
        return dict(status="unavailable", reason="Check data, units, time window or grid coverage")


async def regional_forecast(mode, lat, lon):
    if mode not in ("mountain", "coastal"):
        raise ValueError("Choose mountain or coastal")
    number(lat, -89, 89)
    number(lon, -179, 179)
    now = datetime.now(timezone.utc)
    start, hours = window(now)
    names = ["weather", "terrain" if mode == "mountain" else "marine"]
    async with httpx.AsyncClient(timeout=20) as client:
        parts = await asyncio.gather(*(_part(n, client, lat, lon, hours) for n in names))
    count = sum(p["status"] == "available" for p in parts)
    return dict(mode=mode, latitude=lat, longitude=lon, source="Open-Meteo",
                requested_utc=now.isoformat(), start_ist=start.astimezone(IST).isoformat(),
                end_ist=hours[-1].astimezone(IST).isoformat(),
                status=["unavailable", "partial", "available"][count],
                official_alerts="not_checked", prediction=None, risk_category="GREY",
                reason="Forecast only. No linked road evidence or official alert check.",
                **dict(zip(names, parts)))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["mountain", "coastal"])
    parser.add_argument("latitude", type=float)
    parser.add_argument("longitude", type=float)
    args = parser.parse_args()
    try:
        result = asyncio.run(regional_forecast(args.mode, args.latitude, args.longitude))
    except ValueError as exc:
        parser.error(str(exc))
    print(json.dumps(result, indent=2, allow_nan=False))
    raise SystemExit(int(result["status"] == "unavailable"))

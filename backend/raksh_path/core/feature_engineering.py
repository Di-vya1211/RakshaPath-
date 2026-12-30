"""India pilot: notebook 10 feature order, previous 14 complete IST days.
Open-Meteo model data and Copernicus DEM GLO-90 via Open-Meteo.
Research only. This module makes no hazard or road safety decision.
"""
import asyncio
import calendar
import json
import math
import sys
from datetime import date, datetime, timedelta, timezone

import httpx

IST = timezone(timedelta(hours=5, minutes=30))
DAILY = ("rain_sum", "precipitation_sum", "temperature_2m_min",
         "temperature_2m_max", "wind_speed_10m_max")
UNITS = dict(zip(DAILY, ("mm", "mm", "°C", "°C", "km/h")))
WEATHER = "https://api.open-meteo.com/v1/forecast"
ELEVATION = "https://api.open-meteo.com/v1/elevation"


def number(x, low=-math.inf, high=math.inf):
    if type(x) not in (float, int) or not math.isfinite(x) or not low <= x <= high:
        raise ValueError("Missing, non-finite or out-of-range input")
    return float(x)


def grid(lat, lon):
    number(lat, -89, 89)
    number(lon, -179, 179)
    step = math.degrees(100 / 6371000)
    pts = [(lat + i*step, lon + j*step/math.cos(math.radians(lat)))
           for i in (1, 0, -1) for j in (-1, 0, 1)]
    return {key: ",".join(f"{pt[i]:.7f}" for pt in pts)
            for i, key in enumerate(("latitude", "longitude"))}


def terrain(z):
    if len(z) != 9:
        raise ValueError("Expected a 3 by 3 elevation grid")
    a,b,c,d,e,f,g,h,i = [number(v, -500, 9000) for v in z]
    dx = (c-a + 2*(f-d) + i-g)/800
    dy = (a-g + 2*(b-h) + c-i)/800
    return dict(elevation_m=e, slope_deg=math.degrees(math.atan(math.hypot(dx,dy))),
                local_relief_m=max(z)-min(z))


def build_features(day, daily, site):
    """day is the prediction date in IST. Input ends at D-1."""
    expected = [(day-timedelta(days=i)).isoformat() for i in range(14,0,-1)]
    if daily["time"] != expected or any(len(daily[k]) != 14 for k in DAILY):
        raise ValueError("Need exactly 14 ordered complete days ending yesterday")
    rain = [number(x, 0) for x in daily["rain_sum"]]
    result = {k+"_lag1": number(daily[k][-1], -math.inf if k.startswith("temperature") else 0)
              for k in DAILY}
    if result["temperature_2m_min_lag1"] > result["temperature_2m_max_lag1"]:
        raise ValueError("Inverted temperature range")
    for n in (3,7,14):
        result[f"rain_prev_{n}d_mm"] = math.fsum(rain[-n:])
    result["rain_peak_prev_7d_mm"] = max(rain[-7:])
    result["elevation_m"] = number(site["elevation_m"], -500, 9000)
    result["slope_deg"] = number(site["slope_deg"], 0, 90)
    result["local_relief_m"] = number(site["local_relief_m"], 0)
    theta = 2*math.pi*(day.timetuple().tm_yday-1)/(365+calendar.isleap(day.year))
    result.update(season_sin=math.sin(theta), season_cos=math.cos(theta))
    return result


def parse_payload(day, weather, heights):
    if weather.get("utc_offset_seconds") != 19800:
        raise ValueError("Expected IST")
    if any(weather["daily_units"].get(k)!=u for k,u in UNITS.items()):
        raise ValueError("Check weather units")
    daily = weather["daily"]
    if len(daily["time"])!=15 or daily["time"][-1]!=day.isoformat():
        raise ValueError("Unexpected date window. Retry after IST midnight.")
    complete = {k:daily[k][:-1] for k in ("time",)+DAILY}
    return build_features(day, complete, terrain(heights["elevation"]))


async def fetch_features(latitude, longitude):
    """Calls public providers with supplied coordinates. No location persistence."""
    coords = grid(latitude, longitude)
    now = datetime.now(IST)
    params = dict(latitude=latitude, longitude=longitude, timezone="Asia/Kolkata",
                  past_days=14, forecast_days=1, daily=",".join(DAILY))
    async with httpx.AsyncClient(timeout=20) as client:
        w,t = await asyncio.gather(client.get(WEATHER,params=params),
                                   client.get(ELEVATION,params=coords))
        w.raise_for_status()
        t.raise_for_status()
    values = parse_payload(now.date(),w.json(),t.json())
    if datetime.now(IST).date()!=now.date():
        raise ValueError("Date changed. Retry.")
    return {"date_ist":now.date().isoformat(),"feature_count":len(values),"features":values,
            "source":"Open-Meteo and Copernicus GLO-90","prediction":None}


if __name__ == "__main__":
    if len(sys.argv)!=3:
        sys.exit("Usage: python -m raksh_path.core.feature_engineering LAT LON")
    try:
        result=asyncio.run(fetch_features(float(sys.argv[1]),float(sys.argv[2])))
    except httpx.HTTPStatusError as exc:
        sys.exit(f"Provider HTTP {exc.response.status_code}. No features produced.")
    except httpx.RequestError:
        sys.exit("Provider connection failed. No features produced.")
    except (ValueError,TypeError,KeyError,IndexError) as exc:
        sys.exit(f"Features unavailable: {exc}")
    print(json.dumps(result,indent=2))

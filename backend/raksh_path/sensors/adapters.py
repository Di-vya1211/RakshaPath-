"""
External Environmental & Disaster Data Adapters (Module 1).
Integrates genuine Open-Meteo APIs and honest, credential-aware adapters for
IMD, CWC, NDMA/Sachet, Sentinel-1, ISRO/Bhuvan, and Google Flood Hub.
Never pretends a source is connected when credentials or endpoints are absent/unreachable.
"""
import os
import math
from datetime import timedelta
import logging
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from typing import Dict, Any, List, Optional

import httpx

from raksh_path.sensors.base import DataSourceAdapter, AdapterFetchResult
from raksh_path.db.database import save_sensor_observation

logger = logging.getLogger("raksh_path.sensors.adapters")


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _weather_window(data, synced_at):
    """UTC model estimates. Hourly sums are labelled by the end of the interval."""
    def utc(value):
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)

    def amount(x):
        if type(x) not in (int, float) or not math.isfinite(x) or x < 0:
            raise ValueError("Missing or invalid weather amount")
        return float(x)

    if data.get("utc_offset_seconds") != 0:
        raise ValueError("Expected UTC")
    for field in ("rain", "precipitation"):
        if data["hourly_units"][field] != "mm":
            raise ValueError("Expected millimetres")
    now = utc(synced_at)
    current = utc(data["current"]["time"])
    if not -300 <= (now - current).total_seconds() <= 3600:
        raise ValueError("Weather timestamp outside allowed window")
    end = now.replace(minute=0, second=0, microsecond=0)
    hourly = data["hourly"]
    times = [utc(t) for t in hourly["time"]]
    if len(set(times)) != len(times) or not len(times) == len(hourly["rain"]) == len(hourly["precipitation"]):
        raise ValueError("Duplicate or misaligned weather series")
    index = {t: i for i, t in enumerate(times)}
    rain = amount(hourly["rain"][index[end]])
    forecast = [amount(hourly["precipitation"][index[end + timedelta(hours=h)]])
                for h in range(1, 7)]
    return end.isoformat(), rain, forecast


def _parse_retry_after_seconds(value: Optional[str], now: datetime) -> Optional[float]:
    if not value:
        return None
    raw = str(value).strip()
    if not raw:
        return None
    if raw.isdigit():
        return max(0.0, float(int(raw)))
    try:
        dt = parsedate_to_datetime(raw)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return max(0.0, (dt.astimezone(timezone.utc) - now).total_seconds())
    except (TypeError, ValueError, OverflowError):
        return None


class OpenMeteoWeatherAdapter(DataSourceAdapter):
    source_id = "open_meteo_weather"
    source_name = "Open-Meteo Weather & Precipitation Forecast"
    category = "weather"
    poll_interval_sec = 600
    requires_credentials = False
    base_backoff_sec = 300.0   # 5 minutes
    max_backoff_sec = 3600.0   # 1 hour cap

    def __init__(self, clock=None):
        super().__init__()
        self._clock = clock or (lambda: datetime.now(timezone.utc))
        self._cooldown_until: Optional[datetime] = None
        self._consecutive_429s: int = 0

    def _in_cooldown(self, now: datetime) -> bool:
        return self._cooldown_until is not None and now < self._cooldown_until

    def get_health(self) -> Dict[str, Any]:
        health = super().get_health()
        now = self._clock()
        if self._in_cooldown(now):
            health["status"] = "unavailable"
            health["is_live_verified"] = False
            health["stale"] = True
            health["cooldown_until"] = self._cooldown_until.isoformat()
            health["consecutive_429s"] = self._consecutive_429s
        return health

    async def fetch(self, region_id: str, lat: float, lon: float) -> AdapterFetchResult:
        now = self._clock()
        synced_at = now.isoformat()
        if self._in_cooldown(now):
            until_iso = self._cooldown_until.isoformat()
            logger.info("Open-Meteo Weather in 429 cooldown until %s; skipping fetch for %s", until_iso, region_id)
            res = AdapterFetchResult(
                source_id=self.source_id,
                source_name=self.source_name,
                category=self.category,
                status="unavailable",
                last_sync_at=synced_at,
                observations=[],
                error=f"Cooldown active after HTTP 429 until {until_iso} (weather unavailable/stale — not fresh or safe)",
                is_live_verified=False,
            )
            self.last_result = res
            return res

        url = (
            f"https://api.open-meteo.com/v1/forecast"
            f"?latitude={lat}&longitude={lon}"
            f"&current=precipitation,rain,weather_code,wind_speed_10m"
            f"&hourly=precipitation,rain&forecast_days=2&timezone=UTC"
        )
        try:
            async with httpx.AsyncClient(timeout=4.5) as client:
                resp = await client.get(url)
                resp.raise_for_status()
                data = resp.json()

            current = data.get("current", {})
            src_ts, rain_now, hourly_precip = _weather_window(data, synced_at)

            obs = {
                "sensor_id": f"EXT-OMW-{region_id.upper()}",
                "source_id": self.source_id,
                "region_id": region_id,
                "rainfall_mm_h": rain_now,
                "source_timestamp": str(src_ts),
                "synced_at": synced_at,
                "quality_flag": "ok",
                "is_synthetic": False,
                "raw": {
                    "wind_speed_10m_kph": current.get("wind_speed_10m"),
                    "weather_code": current.get("weather_code"),
                    "next_6h_precip_mm": hourly_precip,
                    "model_current_time_utc": current["time"],
                    "forecast_window": "six hourly slots starting at UTC hour floor",
                },
            }
            save_sensor_observation(obs)
            self._consecutive_429s = 0
            self._cooldown_until = None
            res = AdapterFetchResult(
                source_id=self.source_id,
                source_name=self.source_name,
                category=self.category,
                status="connected",
                source_timestamp=str(src_ts),
                last_sync_at=synced_at,
                observations=[obs],
                is_live_verified=True,
            )
        except httpx.HTTPStatusError as exc:
            if exc.response is not None and exc.response.status_code == 429:
                self._consecutive_429s += 1
                exp_delay = min(self.base_backoff_sec * (2 ** (self._consecutive_429s - 1)), self.max_backoff_sec)
                retry_after = _parse_retry_after_seconds((exc.response.headers or {}).get("Retry-After"), now)
                delay = min(retry_after, self.max_backoff_sec) if retry_after is not None else exp_delay
                self._cooldown_until = now + timedelta(seconds=delay)
                until_iso = self._cooldown_until.isoformat()
                logger.warning(
                    "Open-Meteo Weather HTTP 429 for %s; backing off %.0fs until %s (attempt #%d)",
                    region_id, delay, until_iso, self._consecutive_429s,
                )
                res = AdapterFetchResult(
                    source_id=self.source_id,
                    source_name=self.source_name,
                    category=self.category,
                    status="unavailable",
                    last_sync_at=synced_at,
                    observations=[],
                    error=f"HTTP 429 rate limited; cooldown until {until_iso} (weather unavailable/stale — not fresh or safe)",
                    is_live_verified=False,
                )
            else:
                logger.warning("Open-Meteo Weather fetch unavailable for %s: %s", region_id, exc)
                res = AdapterFetchResult(
                    source_id=self.source_id,
                    source_name=self.source_name,
                    category=self.category,
                    status="unavailable",
                    last_sync_at=synced_at,
                    error=str(exc),
                    is_live_verified=False,
                )
        except Exception as exc:
            logger.warning("Open-Meteo Weather fetch unavailable for %s: %s", region_id, exc)
            res = AdapterFetchResult(
                source_id=self.source_id,
                source_name=self.source_name,
                category=self.category,
                status="unavailable",
                last_sync_at=synced_at,
                error=str(exc),
                is_live_verified=False,
            )
        self.last_result = res
        return res


def _river_grid(data, lat, lon, synced_at):
    """Check UTC day coverage. Grid proximity cannot establish a catchment match."""
    def valid(x, limit):
        return type(x) in (float, int) and math.isfinite(x) and abs(x) <= limit

    a, b = data.get("latitude"), data.get("longitude")
    if not all(valid(x, n) for x, n in ((lat, 90), (lon, 180), (a, 90), (b, 180))):
        raise ValueError("Invalid requested or returned river grid coordinates")
    if data.get("utc_offset_seconds") != 0:
        raise ValueError("Expected a UTC daily series")
    if data.get("daily_units", {}).get("river_discharge") not in ("m³/s", "m3/s"):
        raise ValueError("Unexpected river discharge unit")
    daily = data["daily"]
    dates, flows = daily["time"], daily["river_discharge"]
    if not isinstance(flows, list) or not flows or len(dates) != len(flows):
        raise ValueError("Missing or mismatched daily river series")
    today = datetime.fromisoformat(synced_at).astimezone(timezone.utc).date()
    if dates != [(today + timedelta(days=i)).isoformat() for i in range(len(flows))]:
        raise ValueError("Stale, future or discontinuous river forecast dates")
    for value in flows:
        if value is not None and (type(value) not in (int, float)
                                  or not math.isfinite(value) or value < 0):
            raise ValueError("Invalid river discharge")
    h = (math.sin(math.radians(a - lat) / 2) ** 2
         + math.cos(math.radians(lat)) * math.cos(math.radians(a))
         * math.sin(math.radians(b - lon) / 2) ** 2)
    return {
        "requested_lat": lat, "requested_lon": lon,
        "grid_lat": a, "grid_lon": b,
        "grid_km": round(12742 * math.asin(math.sqrt(min(1, h))), 2),
        "kind": "model_forecast", "catchment_verified": False,
        "missing_days": flows.count(None), "daily": daily,
    }


class OpenMeteoFloodAdapter(DataSourceAdapter):
    source_id = "open_meteo_flood"
    source_name = "Open-Meteo GloFAS River Discharge Forecast"
    category = "river_forecast"
    poll_interval_sec = 1800
    requires_credentials = False

    async def fetch(self, region_id: str, lat: float, lon: float) -> AdapterFetchResult:
        url = (
            f"https://flood-api.open-meteo.com/v1/flood"
            f"?latitude={lat}&longitude={lon}"
            f"&daily=river_discharge,river_discharge_mean&forecast_days=3"
        )
        synced_at = _now_iso()
        try:
            import asyncio
            async with httpx.AsyncClient(timeout=8.0) as client:
                for attempt in range(2):
                    try:
                        resp = await client.get(url)
                        resp.raise_for_status()
                        break
                    except httpx.HTTPStatusError as err:
                        if attempt or err.response.status_code not in (502, 503, 504):
                            raise
                    except (httpx.TimeoutException, httpx.NetworkError):
                        if attempt:
                            raise
                    await asyncio.sleep(0.5)
                data = resp.json()

            synced_at = _now_iso()
            raw = _river_grid(data, lat, lon, synced_at)
            src_ts = raw["daily"]["time"][0]
            discharge_val = raw["daily"]["river_discharge"][0]
            if discharge_val is None:
                raise ValueError("No river discharge for current UTC day")

            obs = {
                "sensor_id": f"EXT-OMF-{region_id.upper()}",
                "source_id": self.source_id,
                "region_id": region_id,
                "discharge_cumecs": discharge_val,
                "source_timestamp": str(src_ts),
                "synced_at": synced_at,
                "quality_flag": "unverified_forecast",
                "is_synthetic": False,
                "raw": raw,
            }
            save_sensor_observation(obs)
            res = AdapterFetchResult(
                source_id=self.source_id,
                source_name=self.source_name,
                category=self.category,
                status="degraded" if raw["missing_days"] else "connected",
                source_timestamp=str(src_ts),
                last_sync_at=synced_at,
                observations=[obs],
                is_live_verified=False,
            )
        except Exception as exc:
            logger.warning("Open-Meteo Flood fetch unavailable for %s: %s", region_id, str(exc).strip() or type(exc).__name__)
            res = AdapterFetchResult(
                source_id=self.source_id,
                source_name=self.source_name,
                category=self.category,
                status="unavailable",
                last_sync_at=synced_at,
                error=str(exc).strip() or type(exc).__name__,
                is_live_verified=False,
            )
        self.last_result = res
        return res

    def get_health(self):
        from raksh_path.core.hazard_schema import FRESHNESS_LIMITS_SECONDS

        state = super().get_health()
        if state["observations"]:
            now = datetime.fromisoformat(_now_iso()).astimezone(timezone.utc)
            age = (now - datetime.fromisoformat(state["last_sync_at"])).total_seconds()
            if (not 0 <= age < FRESHNESS_LIMITS_SECONDS[self.source_id]
                    or state["source_timestamp"] != now.date().isoformat()):
                state.update(status="unavailable", observations=[], observations_count=0,
                             is_live_verified=False, error="Expired river forecast cache")
        return state


def _official_probe_time(payload, source_id, sync):
    """Check timing only. This does not authenticate an agency or locate an alert."""
    from raksh_path.core.hazard_schema import FRESHNESS_LIMITS_SECONDS, DEFAULT_FRESHNESS_LIMIT_SEC

    def parse(value):
        if not isinstance(value, str):
            raise ValueError
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if dt.utcoffset() is None:
            raise ValueError
        return dt.astimezone(timezone.utc)

    if not isinstance(payload, dict):
        raise ValueError
    issued, now = parse(payload.get("timestamp")), parse(sync)
    key = {"imd_radar": "imd_weather", "cwc_gauge": "cwc_river"}.get(source_id, source_id)
    ttl = FRESHNESS_LIMITS_SECONDS.get(key, DEFAULT_FRESHNESS_LIMIT_SEC)
    if not 0 <= (now - issued).total_seconds() < ttl:
        raise ValueError
    if "expires_at" in payload and parse(payload["expires_at"]) <= now:
        raise ValueError
    return issued.isoformat()


class ConfiguredOfficialAdapter(DataSourceAdapter):
    """
    Generic credential-gated adapter for official national/satellite feeds
    (IMD, CWC, NDMA/Sachet, Sentinel-1, ISRO/Bhuvan, Google Flood Hub).
    Honestly reports `not_configured` when official endpoint/token env vars are absent.
    """

    def __init__(
        self,
        source_id: str,
        source_name: str,
        category: str,
        endpoint_env: str,
        token_env: Optional[str] = None,
        poll_interval_sec: int = 900,
    ):
        self.source_id = source_id
        self.source_name = source_name
        self.category = category
        self.endpoint_env = endpoint_env
        self.token_env = token_env
        self.poll_interval_sec = poll_interval_sec
        self.requires_credentials = True
        super().__init__()

    async def fetch(self, region_id: str, lat: float, lon: float) -> AdapterFetchResult:
        synced_at = _now_iso()
        endpoint = os.environ.get(self.endpoint_env, "").strip()
        token = os.environ.get(self.token_env, "").strip() if self.token_env else ""

        if not endpoint or (self.token_env and not token):
            missing = [v for v, val in [(self.endpoint_env, endpoint), (self.token_env, token)] if v and not val]
            res = AdapterFetchResult(
                source_id=self.source_id,
                source_name=self.source_name,
                category=self.category,
                status="not_configured",
                last_sync_at=synced_at,
                requires_credentials=True,
                is_live_verified=False,
                error=f"Official feed not configured. Missing env var(s): {', '.join(missing)}",
            )
            self.last_result = res
            return res

        headers = {"Authorization": f"Bearer {token}"} if token else {}
        try:
            if httpx.URL(endpoint).scheme != "https":
                raise ValueError
            async with httpx.AsyncClient(timeout=5.0) as client:
                resp = await client.get(
                    endpoint,
                    params={"region_id": region_id, "lat": lat, "lon": lon},
                    headers=headers,
                )
                resp.raise_for_status()
                synced_at = _now_iso()
                if resp.content.lstrip().startswith(b"<"):
                    raise ValueError
                src_ts = _official_probe_time(resp.json(), self.source_id, synced_at)
            # Generic JSON cannot establish provenance, alert lifecycle or area.
            # Keep all observations out of storage and hazard scoring.
            status = "degraded"
            error = "Feed reachable. Source-specific verification pending."
        except httpx.HTTPError:
            status, src_ts, error = "unavailable", None, "Official feed request failed."
        except (ValueError, TypeError, OverflowError, httpx.InvalidURL):
            status, src_ts, error = "unavailable", None, "Unsupported feed, URL or invalid time."
        res = AdapterFetchResult(
            source_id=self.source_id, source_name=self.source_name, category=self.category,
            status=status, source_timestamp=src_ts, last_sync_at=synced_at,
            requires_credentials=True, is_live_verified=False, error=error,
        )
        self.last_result = res
        return res


class AdapterRegistry:
    def __init__(self):
        self.adapters: Dict[str, DataSourceAdapter] = {}
        self._register_defaults()

    def _register_defaults(self) -> None:
        self.register(OpenMeteoWeatherAdapter())
        self.register(OpenMeteoFloodAdapter())
        self.register(ConfiguredOfficialAdapter(
            source_id="imd_radar",
            source_name="IMD Rainfall Observations & Doppler Radar",
            category="weather",
            endpoint_env="IMD_API_URL",
            token_env="IMD_API_KEY",
            poll_interval_sec=600,
        ))
        self.register(ConfiguredOfficialAdapter(
            source_id="cwc_gauge",
            source_name="CWC River Gauge & Discharge Telemetry",
            category="river_gauge",
            endpoint_env="CWC_API_URL",
            token_env="CWC_API_KEY",
            poll_interval_sec=900,
        ))
        self.register(ConfiguredOfficialAdapter(
            source_id="ndma_sachet",
            source_name="NDMA / Sachet Common Alerting Protocol (CAP)",
            category="warning",
            endpoint_env="NDMA_SACHET_FEED_URL",
            token_env=None,
            poll_interval_sec=300,
        ))
        self.register(ConfiguredOfficialAdapter(
            source_id="sentinel1_flood",
            source_name="Copernicus Sentinel-1 SAR Flood Extent",
            category="satellite",
            endpoint_env="SENTINEL1_API_URL",
            token_env="SENTINEL_HUB_TOKEN",
            poll_interval_sec=3600,
        ))
        self.register(ConfiguredOfficialAdapter(
            source_id="isro_bhuvan",
            source_name="ISRO / NRSC Bhuvan Geospatial Flood Layer",
            category="satellite",
            endpoint_env="BHUVAN_API_URL",
            token_env="BHUVAN_API_TOKEN",
            poll_interval_sec=3600,
        ))
        self.register(ConfiguredOfficialAdapter(
            source_id="google_flood_hub",
            source_name="Google Flood Hub River Forecast API",
            category="flood_hub",
            endpoint_env="GOOGLE_FLOOD_HUB_URL",
            token_env="GOOGLE_FLOOD_HUB_KEY",
            poll_interval_sec=1800,
        ))
        self.register(ConfiguredOfficialAdapter(
            source_id="incois_coastal",
            source_name="INCOIS Tsunami, High-Wave & Storm Surge Advisories",
            category="coastal",
            endpoint_env="INCOIS_API_URL",
            token_env="INCOIS_API_KEY",
            poll_interval_sec=900,
        ))
        self.register(ConfiguredOfficialAdapter(
            source_id="bro_mountain",
            source_name="BRO / State PWD Mountain Pass & Road Closure Advisories",
            category="mountain_roads",
            endpoint_env="BRO_ADVISORY_URL",
            token_env="BRO_API_KEY",
            poll_interval_sec=1800,
        ))
        self.register(ConfiguredOfficialAdapter(
            source_id="gsi_landslide",
            source_name="GSI Landslide Susceptibility & Early Warning Feed",
            category="landslide",
            endpoint_env="GSI_LANDSLIDE_URL",
            token_env="GSI_API_KEY",
            poll_interval_sec=3600,
        ))
        self.register(ConfiguredOfficialAdapter(
            source_id="gtfs_realtime",
            source_name="State Transport GTFS-Realtime Transit Feed",
            category="transit",
            endpoint_env="GTFS_RT_FEED_URL",
            token_env="GTFS_RT_API_KEY",
            poll_interval_sec=300,
        ))

    def register(self, adapter: DataSourceAdapter) -> None:
        self.adapters[adapter.source_id] = adapter

    async def sync_region(self, region_id: str, lat: float, lon: float) -> List[Dict[str, Any]]:
        results = []
        for adapter in self.adapters.values():
            res = await adapter.fetch(region_id, lat, lon)
            results.append(res.to_dict())
        return results

    def list_health(self) -> List[Dict[str, Any]]:
        return [a.get_health() for a in self.adapters.values()]


adapter_registry = AdapterRegistry()

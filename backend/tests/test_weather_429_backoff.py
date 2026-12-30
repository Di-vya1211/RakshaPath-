"""Tests for OpenMeteoWeatherAdapter HTTP 429 Retry-After & exponential backoff."""
import asyncio
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import httpx

from raksh_path.sensors.adapters import OpenMeteoWeatherAdapter


def _make_429_response(headers=None):
    req = httpx.Request("GET", "https://api.open-meteo.com/v1/forecast")
    return httpx.Response(429, headers=headers or {}, request=req)


def _make_ok_response(now: datetime):
    req = httpx.Request("GET", "https://api.open-meteo.com/v1/forecast")
    ts = now.replace(minute=0, second=0, microsecond=0).strftime("%Y-%m-%dT%H:%M")
    times = [(now.replace(minute=0, second=0, microsecond=0) + timedelta(hours=i)).strftime("%Y-%m-%dT%H:%M") for i in range(12)]
    body = {
        "utc_offset_seconds": 0,
        "timezone": "GMT",
        "current_units": {"precipitation": "mm", "rain": "mm", "wind_speed_10m": "km/h"},
        "hourly_units": {"precipitation": "mm", "rain": "mm"},
        "current": {"time": ts, "precipitation": 0.2, "rain": 0.2, "weather_code": 61, "wind_speed_10m": 10.0},
        "hourly": {"time": times, "precipitation": [0.2] * 12, "rain": [0.2] * 12},
    }
    return httpx.Response(200, json=body, request=req)


class _FakeAsyncClient:
    def __init__(self, responses, calls):
        self._responses = responses
        self._calls = calls

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        pass

    async def get(self, url):
        self._calls.append(url)
        return self._responses.pop(0)


def test_retry_after_header_is_respected_and_skips_requests_during_cooldown():
    clock = [datetime(2026, 12, 30, 12, 0, 0, tzinfo=timezone.utc)]
    adapter = OpenMeteoWeatherAdapter(clock=lambda: clock[0])
    calls = []
    responses = [_make_429_response({"Retry-After": "900"}), _make_ok_response(clock[0] + timedelta(seconds=901))]

    with patch("raksh_path.sensors.adapters.httpx.AsyncClient", lambda **kw: _FakeAsyncClient(responses, calls)), \
         patch("raksh_path.sensors.adapters.save_sensor_observation"):
        r1 = asyncio.run(adapter.fetch("prayagraj", 25.43, 81.84))
        assert r1.status == "unavailable"
        assert r1.is_live_verified is False
        assert r1.observations == []
        assert "stale" in (r1.error or "").lower()
        assert len(calls) == 1

        # Inside 900s Retry-After window -> no network request, clearly unavailable/stale
        clock[0] += timedelta(seconds=300)
        r2 = asyncio.run(adapter.fetch("prayagraj", 25.43, 81.84))
        assert len(calls) == 1
        assert r2.status == "unavailable"
        assert r2.is_live_verified is False
        h = adapter.get_health()
        assert h["status"] == "unavailable"
        assert h["stale"] is True
        assert h["is_live_verified"] is False

        # After cooldown expires -> fetch succeeds and resets backoff
        clock[0] += timedelta(seconds=601)
        r3 = asyncio.run(adapter.fetch("prayagraj", 25.43, 81.84))
        assert len(calls) == 2
        assert r3.status == "connected"
        assert r3.is_live_verified is True
        assert adapter._consecutive_429s == 0
        assert adapter._cooldown_until is None


def test_exponential_backoff_without_retry_after_caps_at_max():
    clock = [datetime(2026, 12, 30, 12, 0, 0, tzinfo=timezone.utc)]
    adapter = OpenMeteoWeatherAdapter(clock=lambda: clock[0])
    calls = []
    # Expect delays: 300s, 600s, 1200s, 2400s, 3600s (capped), 3600s (capped)
    expected_delays = [300, 600, 1200, 2400, 3600, 3600]
    responses = [_make_429_response() for _ in expected_delays]

    with patch("raksh_path.sensors.adapters.httpx.AsyncClient", lambda **kw: _FakeAsyncClient(responses, calls)):
        for expected in expected_delays:
            r = asyncio.run(adapter.fetch("prayagraj", 25.43, 81.84))
            assert r.status == "unavailable"
            assert r.is_live_verified is False
            actual_delay = (adapter._cooldown_until - clock[0]).total_seconds()
            assert actual_delay == expected
            clock[0] = adapter._cooldown_until + timedelta(seconds=1)

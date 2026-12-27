import unittest
from unittest.mock import AsyncMock, Mock, patch

from raksh_path.sensors import adapters as a
from raksh_path.core.disaster_types import suggest_hazard_from_signals

NOW = "2026-12-27T14:48:00+00:00"


class RiverTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.data = dict(latitude=27.175003, longitude=78.025024, utc_offset_seconds=0,
                         daily_units={"river_discharge": "m³/s"},
                         daily=dict(time=["2026-12-27", "2026-12-28", "2026-12-29"],
                                    river_discharge=[87.72, 76.62, 72.28]))
        self.adapter = a.OpenMeteoFloodAdapter()

    async def fetch(self):
        response = Mock()
        response.json.return_value = self.data
        with patch.object(a, "_now_iso", return_value=NOW), patch.object(
                a, "save_sensor_observation") as save, patch.object(a.httpx, "AsyncClient") as client:
            client.return_value.__aenter__.return_value.get = AsyncMock(return_value=response)
            result = await self.adapter.fetch("agra", 27.1767, 78.0081)
            self.assertEqual(save.call_count, len(result.observations))
            self.assertFalse(result.is_live_verified)
            return result

    async def test_grid(self):
        result = await self.fetch()
        self.assertEqual(result.status, "connected")
        self.assertEqual(result.category, "river_forecast")
        obs = result.observations[0]
        self.assertEqual(obs["discharge_cumecs"], 87.72)
        self.assertAlmostEqual(obs["raw"]["grid_km"], 1.69, delta=.02)
        self.assertFalse(obs["raw"]["catchment_verified"])

    async def test_null_today(self):
        for flows in ([None]*3, [None, 1, 2]):
            self.data["daily"]["river_discharge"] = flows
            self.assertFalse((await self.fetch()).observations)

    async def test_zero_and_partial(self):
        self.data["daily"]["river_discharge"] = [0, None, 1]
        result = await self.fetch()
        self.assertEqual(result.status, "degraded")
        self.assertEqual(result.observations[0]["discharge_cumecs"], 0)

    async def test_invalid(self):
        for x in (-1, float("nan"), True, "3"):
            self.data["daily"]["river_discharge"][0] = x
            self.assertFalse((await self.fetch()).observations)

    async def test_dates(self):
        for day in ("2026-12-26", "2026-12-28"):
            self.data["daily"]["time"][0] = day
            self.assertFalse((await self.fetch()).observations)

    async def test_grid_missing(self):
        del self.data["latitude"]
        self.assertFalse((await self.fetch()).observations)

    async def test_units(self):
        self.data["daily_units"]["river_discharge"] = "m"
        self.assertFalse((await self.fetch()).observations)

    async def test_cache(self):
        await self.fetch()
        with patch.object(a, "_now_iso", return_value=NOW):
            self.assertEqual(self.adapter.get_health()["observations_count"], 1)
        with patch.object(a, "_now_iso", return_value="2026-12-27T15:49:00+00:00"):
            self.assertFalse(self.adapter.get_health()["observations"])

    async def test_no_forecast_scoring(self):
        self.data["daily"]["river_discharge"][0] = 9000
        obs = (await self.fetch()).observations[0]
        self.assertEqual(suggest_hazard_from_signals(27, 78, {}, river_obs=obs),
                         suggest_hazard_from_signals(27, 78, {}))

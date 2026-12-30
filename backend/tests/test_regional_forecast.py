import asyncio
import unittest
from datetime import datetime, timezone
from unittest.mock import patch

import httpx
from raksh_path.core import regional_forecast as rf


class RegionalTests(unittest.TestCase):
    def setUp(self):
        self.now = datetime(2026, 12, 31, 23, 14, tzinfo=timezone.utc)
        self.start, self.hours = rf.window(self.now)
        self.data = self.payload(False)

    def payload(self, sea):
        fields = rf.WAVE_FIELDS if sea else rf.WEATHER_FIELDS
        return dict(latitude=19, longitude=73, utc_offset_seconds=0, hourly_units=fields.copy(),
                    hourly=dict(time=[t.strftime("%Y-%m-%dT%H:%M") for t in [self.start]+self.hours],
                                **{k: [99, 1, 2, 3, 4, 5, 6] for k in fields}))

    def weather(self):
        return rf.parse(self.data, self.hours, 19, 73, False)

    def test_midnight(self):
        self.assertEqual(self.start.isoformat(), "2027-01-01T00:00:00+00:00")
        self.assertEqual(rf.window(self.start)[0], self.start)

    def test_totals(self):
        x = self.weather()
        self.assertEqual(x["precipitation_mm"], 21)
        self.assertEqual(x["peak_gust_kmh"], 6)
        self.assertEqual(x["snowfall_cm"], 21)

    def test_no_missing_as_zero(self):
        self.data["hourly"]["snowfall"][3] = None
        self.assertRaises(ValueError, self.weather)

    def test_units(self):
        self.data["hourly_units"]["wind_speed_10m"] = "mph"
        self.assertRaises(ValueError, self.weather)

    def test_duplicate(self):
        self.data["hourly"]["time"][0] = self.data["hourly"]["time"][1]
        self.assertRaises(ValueError, self.weather)

    def test_old_forecast(self):
        self.data["hourly"]["time"][-1] = "2020-01-01T00:00"
        self.assertRaises(ValueError, self.weather)

    def test_distant_sea_grid(self):
        self.assertRaises(ValueError, rf.parse, self.payload(True), self.hours, 28, 77, True)

    def test_invalid_coordinates(self):
        with self.assertRaises(ValueError):
            asyncio.run(rf.regional_forecast("mountain", 95, 77))

    def run_mode(self, mode, fail=()):
        async def get(url, params):
            if url in fail:
                raise httpx.ConnectError("offline")
            return httpx.Response(200, request=httpx.Request("GET", url),
                                  json=self.payload(url == rf.MARINE))
        terrain = dict(source="fixture", features=dict(elevation_m=100, slope_deg=2, local_relief_m=5))
        with patch.object(rf, "window", return_value=(self.start, self.hours)), \
             patch.object(httpx, "AsyncClient") as fake_client, \
             patch.object(rf, "fetch_features", return_value=terrain):
            fake_client.return_value.__aenter__.return_value.get = get
            return asyncio.run(rf.regional_forecast(mode, 19, 73))

    def test_coast(self):
        x = self.run_mode("coastal")
        self.assertEqual(x["marine"]["peak_sampled_significant_wave_m"], 6)
        self.assertEqual(x["risk_category"], "GREY")
        self.assertIsNone(x["prediction"])
        self.assertEqual(x["official_alerts"], "not_checked")

    def test_mountains(self):
        x = self.run_mode("mountain")
        self.assertEqual(x["terrain"]["slope_deg"], 2)
        self.assertNotIn("marine", x)

    def test_partial(self):
        x = self.run_mode("coastal", [rf.MARINE])
        self.assertEqual(x["status"], "partial")
        self.assertEqual(x["weather"]["status"], "available")
        self.assertNotIn("peak_sampled_significant_wave_m", x["marine"])

    def test_both_offline(self):
        x = self.run_mode("coastal", [rf.WEATHER, rf.MARINE])
        self.assertEqual(x["status"], "unavailable")
        self.assertEqual(x["risk_category"], "GREY")

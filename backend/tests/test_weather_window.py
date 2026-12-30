from datetime import datetime, timedelta
import asyncio
from unittest.mock import patch
import unittest
from raksh_path.sensors import adapters as a


def make_data():
    return dict(utc_offset_seconds=0, current={"time": "2025-01-01T22:15"},
                hourly_units=dict(rain="mm", precipitation="mm"),
                hourly=dict(time=[(datetime(2025, 1, 1)+timedelta(hours=i)).isoformat() for i in range(48)],
                            rain=[0.0]*48, precipitation=list(range(48))))


NOW = "2025-01-01T22:20:00+00:00"


class WeatherChecks(unittest.TestCase):
    def test_midnight(self):
        payload = make_data()
        payload["hourly"]["rain"][22] = 1.25
        assert a._weather_window(payload, NOW) == ("2025-01-01T22:00:00+00:00", 1.25, [23,24,25,26,27,28])


    def test_zero(self):
        payload = make_data()
        assert a._weather_window(payload, NOW)[1] == 0


    def test_invalid_rain(self):
        payload_data = make_data()
        for bad in [None, -1, float("nan"), float("inf"), False]:
            payload_data["hourly"]["rain"][22] = bad
            with self.assertRaises(ValueError):
                a._weather_window(payload_data, NOW)


    def test_stale(self):
        payload = make_data()
        payload["current"]["time"] = "2024-12-31T22:00"
        with self.assertRaises(ValueError):
            a._weather_window(payload, NOW)


    def test_missing_slot(self):
        payload = make_data()
        payload["hourly"]["time"][25] = "2025-01-04T11:00"
        with self.assertRaises(KeyError):
            a._weather_window(payload, NOW)


    def test_missing_source_never_saved(self):
        payload = make_data()
        payload["current"] = {}
        with patch.object(a, "_now_iso", return_value=NOW), patch.object(a.httpx, "AsyncClient") as client, patch.object(a, "save_sensor_observation") as save:
            import httpx
            response = httpx.Response(200, json=payload, request=httpx.Request("GET","https://example.org"))
            client.return_value.__aenter__.return_value.get.return_value = response
            result = asyncio.run(a.OpenMeteoWeatherAdapter().fetch("test", 27, 78))
            assert result.status == "unavailable"
            save.assert_not_called()

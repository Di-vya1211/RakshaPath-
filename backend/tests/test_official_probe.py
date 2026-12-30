import os
import unittest
from unittest.mock import patch

import httpx
from raksh_path.sensors import adapters as a


NOW = "2026-12-29T10:00:00Z"


class OfficialProbe(unittest.IsolatedAsyncioTestCase):
    async def probe(self, body, expected="unavailable", url="https://example.invalid", code=200):
        adapter = a.ConfiguredOfficialAdapter("imd_radar", "test", "weather", "TEST_FEED")
        with patch.dict(os.environ, {"TEST_FEED": url}), patch.object(a, "_now_iso", return_value=NOW), \
                patch.object(a, "save_sensor_observation") as save, patch.object(a.httpx, "AsyncClient") as client:
            get = client.return_value.__aenter__.return_value.get
            get.return_value = httpx.Response(code, request=httpx.Request("GET", "https://example.invalid"),
                                               **({"content": body} if isinstance(body, bytes) else {"json": body}))
            result = await adapter.fetch("test", 1, 2)
            self.assertEqual(result.status, expected)
            self.assertFalse(result.is_live_verified)
            self.assertFalse(result.observations)
            save.assert_not_called()
            if not url.startswith("https:"):
                get.assert_not_called()
            if expected != "degraded":
                self.assertIsNone(result.source_timestamp)
            return result

    async def test_unconfigured(self):
        await self.probe({}, "not_configured", "")

    async def test_no_cleartext(self):
        await self.probe({}, url="http://example.invalid")

    async def test_missing_or_invalid(self):
        for data in ({}, [], {"timestamp": "bad"}, {"timestamp": "2026-12-29T10:00:00"}):
            await self.probe(data)

    async def test_boundary_and_future(self):
        for t in ("09:30:00", "10:00:01"):
            await self.probe({"timestamp": "2026-12-29T" + t + "Z"})

    async def test_expiry(self):
        await self.probe({"timestamp": NOW, "expires_at": NOW})

    async def test_fresh_is_only_a_probe(self):
        result = await self.probe({"timestamp": "2026-12-29T15:29:00+05:30"}, "degraded")
        self.assertEqual(result.source_timestamp, "2026-12-29T09:59:00+00:00")

    async def test_xml(self):
        await self.probe(b"<rss/>")

    async def test_http_error(self):
        await self.probe({}, code=503)

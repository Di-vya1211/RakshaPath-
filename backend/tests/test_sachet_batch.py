import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
from ml import sachet_monitor as m
from raksh_path.api.ml_routes import preview


class BatchAPI(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        env = patch.dict(os.environ, RAKSHAPATH_SACHET_DIR=tmp.name)
        env.start()
        self.addCleanup(env.stop)
        self.attempt = self.folder / "last_attempt.json"
        self.sample = self.folder / "last_sample.json"

    def seed(self):
        def reply(req):
            if str(req.url) == m.feed.RSS:
                return httpx.Response(200, text='<html>' + ''.join(
                    f'<a href="{m.feed.CAP}{i}">A</a>' for i in range(2)) + '</html>')
            return httpx.Response(200, text=f"""<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">
            <status>Actual</status><scope>Public</scope><msgType>Update</msgType><sender>test</sender>
            <sent>2020-01-01T08:00:00Z</sent><identifier>{str(req.url)[-1]}</identifier>
            <info><event>Example</event><expires>2020-01-01T09:00:00Z</expires></info></alert>""")
        with httpx.Client(transport=httpx.MockTransport(reply)) as client:
            return m.refresh(client, m.directory(), pause=lambda _: None)

    async def get(self, suffix=""):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=preview),
                                     base_url="http://test") as client:
            resp = await client.get("/api/ml/official-alerts/batch" + suffix)
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.headers["cache-control"], "no-store")
        obj = resp.json()
        self.assertIsNone(obj["active_alerts"])
        self.assertFalse(obj["verified"] or obj["dispatch_allowed"])
        self.assertEqual(obj["nh107"], "UNKNOWN")
        if obj["status"] != "preview":
            self.assertNotIn("samples", obj)
        return obj

    async def test_real_worker_format(self):
        self.seed()
        rows = (await self.get())["samples"]
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[0]["time_at_check"], ["EXPIRED"])

    async def test_health(self):
        self.seed()
        data = await self.get("/health")
        self.assertEqual(data["public_records"], 2)
        self.assertNotIn("samples", data)

    async def test_missing(self):
        self.assertEqual((await self.get())["reason"], "CACHE_MISSING")

    async def test_failed_refresh(self):
        result = self.seed()
        m.write(self.attempt, dict(result, state="unavailable"))
        self.assertEqual((await self.get())["reason"], "REFRESH_FAILED")

    async def test_mismatch(self):
        result = self.seed()
        m.write(self.attempt, dict(result, listed=99))
        self.assertEqual((await self.get())["reason"], "SNAPSHOT_MISMATCH")

    async def test_corrupt(self):
        self.seed()
        self.sample.write_bytes(b"{")
        self.assertEqual((await self.get())["reason"], "CACHE_INVALID")

    async def test_future(self):
        result = self.seed()
        m.write(self.attempt, dict(result, checked_at="2099-01-01T00:00:00Z"))
        self.assertEqual((await self.get())["reason"], "CACHE_INVALID")

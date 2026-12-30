import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
from ml import sachet_preview as s
from raksh_path.api.ml_routes import preview


class SachetAPI(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        home = Path(tmp.name)
        mock = patch.object(Path, "home", return_value=home)
        mock.start()
        self.addCleanup(mock.stop)
        self.folder = home / "RakshaPath-Pilot" / "sachet-preview"
        self.folder.mkdir(parents=True)

    def save(self, url, xml):
        path = self.folder / (s.sha256(url.encode()).hexdigest() + ".json")
        path.write_text(json.dumps({"xml": xml}), encoding="utf-8")

    def seed(self, kind="Update", scope="Public", status="Actual"):
        url = s.CAP + "22"
        self.save(s.RSS, f'<html><a href="{url}">Example</a></html>')
        self.save(url, f"""<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">
        <sender>sample</sender><identifier>22</identifier><sent>2020-01-01T12:00:00Z</sent>
        <scope>{scope}</scope><status>{status}</status><msgType>{kind}</msgType>
        <references>sample,21,2020-01-01T11:00:00Z</references>
        <info><event>Example event</event><severity>Moderate</severity>
        <expires>2020-01-01T14:00:00Z</expires><area><areaDesc>Rudraprayag</areaDesc></area>
        </info></alert>""")

    async def get(self, suffix=""):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=preview),
                                     base_url="http://test") as client:
            response = await client.get("/api/ml/official-alerts" + suffix)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["cache-control"], "no-store")
        result = response.json()
        self.assertFalse(result["verified"])
        self.assertFalse(result["dispatch_allowed"])
        self.assertIsNone(result["active_alerts"])
        self.assertEqual(result["nh107"], "UNKNOWN")
        return result

    async def test_missing(self):
        self.assertEqual((await self.get())["reason"], "CACHE_MISSING")

    async def test_bad_cache(self):
        self.save(s.RSS, "<html/>")
        self.assertEqual((await self.get("/health"))["reason"], "CACHE_UNREADABLE")

    async def test_health(self):
        self.seed()
        data = await self.get("/health")
        self.assertNotIn("sample_details", data)
        self.assertFalse(data["live_monitoring"])

    async def test_expired_update(self):
        self.seed()
        data = await self.get()
        self.assertEqual(data["reference_check"]["state"], "NOT_ALL_IN_CACHE")
        self.assertEqual(data["time_windows"], ["EXPIRED"])
        self.assertEqual(data["sample_details"][0]["event"], "Example event")

    async def test_suppressed(self):
        for scope, status in [("Private", "Actual"), ("Public", "Test")]:
            self.seed(scope=scope, status=status)
            result = await self.get()
            self.assertEqual(result["status"], "withheld")
            self.assertNotIn("Example event", str(result))

    async def test_cancel(self):
        self.seed(kind="Cancel")
        self.assertEqual((await self.get())["sample_details"], [])

    async def test_alert(self):
        self.seed(kind="Alert")
        self.assertEqual((await self.get())["reason"], "SINGLE_SAMPLE_ONLY")

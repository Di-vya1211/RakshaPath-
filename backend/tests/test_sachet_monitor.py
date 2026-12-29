import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

import httpx
from ml import sachet_monitor as m

NOW = datetime(2026, 1, 2, tzinfo=timezone.utc)


def doc(i=1, kind="Alert", scope="Public", ref=""):
    return f"""<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">
    <sender>x</sender><identifier>{i}</identifier><status>Actual</status><scope>{scope}</scope>
    <sent>2026-01-01T0{i}:00:00Z</sent><msgType>{kind}</msgType><references>{ref}</references>
    <info><event>Test example</event><expires>2026-01-01T09:00:00Z</expires></info></alert>""".encode()


class Monitor(unittest.TestCase):
    def test_references(self):
        roots = [doc(), doc(2, "Update", ref="x,1,2026-01-01T01:00:00Z"),
                 doc(3, "Cancel", ref="x,2,2026-01-01T02:00:00Z")]
        rows = m.summarize([m.feed.parse(x, "cap") for x in reversed(roots)], NOW)
        self.assertEqual([i["referenced_in_batch"] for i in rows], [False, True, True])
        self.assertEqual(rows[0]["events"], [])
        self.assertEqual(rows[1]["time_at_check"], ["EXPIRED"])

    def test_bad_ref(self):
        row = m.summarize([m.feed.parse(doc(2, "Update", ref="bad"), "cap")], NOW)[0]
        self.assertTrue(row["reference_format_or_time_issue"])

    def test_privacy_and_duplicates(self):
        records = [doc(), doc(), doc(2, scope="Private")]
        self.assertEqual(len(m.summarize([m.feed.parse(d, "cap") for d in records], NOW)), 1)

    def test_conflict(self):
        with self.assertRaises(ValueError):
            m.summarize([m.feed.parse(d, "cap") for d in (doc(), doc(kind="Cancel"))], NOW)

    def test_limit_priority_and_failure(self):
        calls = []
        def handler(req):
            calls.append(str(req.url))
            if str(req.url) == m.feed.RSS:
                return httpx.Response(200, text=f'<html><a href="{m.feed.CAP}1">A</a><a href="{m.feed.CAP}2">Uttarakhand</a></html>')
            if len(calls) > 2:
                return httpx.Response(429)
            return httpx.Response(200, content=doc())
        with tempfile.TemporaryDirectory() as tmp, httpx.Client(transport=httpx.MockTransport(handler)) as client:
            folder = Path(tmp)
            result = m.refresh(client, folder, 1, lambda _: None)
            self.assertEqual(calls, [m.feed.RSS, m.feed.CAP+"2"])
            self.assertIsNone(result["active_alerts"])
            self.assertFalse(result["dispatch_allowed"])
            self.assertEqual(result["state"], "review_only")
            before = (folder/"last_sample.json").read_bytes()
            result = m.refresh(client, folder, 2, lambda _: None)
            self.assertEqual(result["state"], "unavailable")
            self.assertEqual(len(calls), 4)
            self.assertEqual(before, (folder/"last_sample.json").read_bytes())

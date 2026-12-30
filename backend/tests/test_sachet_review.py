import json
import tempfile
import unittest
from pathlib import Path
from ml import sachet_review as r

NOW = r.instant("2026-12-29T13:00:00Z")
INFO = """<info><event>Rain</event><severity>Moderate</severity>
<expires>2026-12-29T14:00:00Z</expires><area><areaDesc>Rudraprayag</areaDesc></area></info>"""
XML = """<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><sender>sample</sender>
<identifier>123</identifier><sent>2026-12-29T12:00:00Z</sent><scope>Public</scope>
<status>Actual</status><msgType>Alert</msgType>""" + INFO + "</alert>"


def run(xml=XML):
    row = r.review(r.preview.parse(xml.encode(), "cap"), NOW)
    assert row["nh107"] == "UNKNOWN" and not row["dispatch_allowed"] and not row["verified"]
    return row


class Review(unittest.TestCase):
    def test_area_is_hint_only(self):
        block = run()["blocks"][0]
        self.assertTrue(block["pilot_text_hint"])
        self.assertEqual(block["time_window"], "WITHIN_WINDOW")
        self.assertEqual(block["expires_ist"], "2026-12-29T19:30:00+05:30")

    def test_expiry_boundary(self):
        self.assertEqual(run(XML.replace("14:00", "13:00"))["blocks"][0]["time_window"], "EXPIRED")

    def test_missing_offset(self):
        self.assertEqual(run(XML.replace("00Z", "00"))["blocks"][0]["time_window"], "UNKNOWN")

    def test_future(self):
        self.assertEqual(run(XML.replace("12:00", "13:30"))["blocks"][0]["time_window"], "FUTURE_ISSUE")

    def test_update_and_cancel(self):
        for msg in ("Update", "Cancel"):
            self.assertEqual(run(XML.replace("Alert", msg))["reason"], "REFERENCE_REVIEW_REQUIRED")

    def test_suppress(self):
        for a, b in [("Actual", "Test"), ("Public", "Restricted")]:
            self.assertFalse(run(XML.replace(a, b))["blocks"])

    def test_multiple_blocks(self):
        self.assertEqual(len(run(XML.replace(INFO, INFO + INFO))["blocks"]), 2)

    def test_cache(self):
        with tempfile.TemporaryDirectory() as tmp:
            link = r.preview.CAP + "123"
            for url, xml in [(r.preview.RSS, '<html><a href="' + link + '">Uttarakhand</a></html>'), (link, XML)]:
                path = Path(tmp) / (r.preview.sha256(url.encode()).hexdigest() + ".json")
                path.write_text(json.dumps({"xml": xml}), encoding="utf-8")
            self.assertEqual(r.review(r.sample(Path(tmp)), NOW), run())


class ReferenceTests(unittest.TestCase):
    def message(self, ref="sample,old,2026-12-29T11:00:00Z"):
        return XML.replace("Alert", "Update").replace(INFO, f"<references>{ref}</references>" + INFO)

    def test_preview(self):
        row = run(self.message())
        self.assertFalse(row["blocks"])
        self.assertEqual(row["update_preview_only"][0]["severity"], "Moderate")
        self.assertEqual(row["reference_check"]["state"], "NOT_ALL_IN_CACHE")

    def test_missing(self):
        self.assertEqual(run(self.message(""))["reference_check"]["state"], "MISSING_REFERENCES")

    def test_bad_reference(self):
        for ref in ("invalid", "sample,old,2026-12-29T14:00:00Z"):
            self.assertEqual(run(self.message(ref))["reference_check"]["state"], "CHECK_FORMAT_OR_TIME")

    def test_cancel(self):
        self.assertNotIn("update_preview_only", run(self.message().replace("Update", "Cancel")))

    def test_private(self):
        self.assertNotIn("update_preview_only", run(self.message().replace("Public", "Private")))

    def test_local_match(self):
        with tempfile.TemporaryDirectory() as d:
            root = r.preview.parse(self.message().encode(), "cap")
            old = XML.replace("123", "old").replace("12:00:00Z", "16:30:00+05:30")
            path = Path(d) / ("a"*64 + ".json")
            for value, expected in [(old.replace("sample", "other"), "NOT_ALL_IN_CACHE"),
                                    (old, "DIRECT_CACHE_MATCH_ONLY")]:
                path.write_text(json.dumps({"xml": value}), encoding="utf-8")
                result = r.review(root, NOW, Path(d))
                self.assertEqual(result["reference_check"]["state"], expected)
                self.assertFalse(result["verified"])
            (Path(d) / ("b"*64 + ".json")).write_text(json.dumps({"xml": old}), encoding="utf-8")
            self.assertEqual(r.review(root, NOW, Path(d))["reference_check"]["state"], "AMBIGUOUS")

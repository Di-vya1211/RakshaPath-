import runpy
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import MagicMock, patch

from raksh_path.core.report_review import review

NOW = datetime(2026, 1, 10, tzinfo=timezone.utc)


def item(age=0, **fields):
    row = dict(id="R1", region_id="agra", data_origin="live", hazard_type="waterlogging",
               reporter_id="A", lat=27.1, lon=78, verification_status="pending",
               created_at=(NOW-timedelta(seconds=age)).isoformat())
    return {**row, **fields}


def check(*history, **updates):
    return review(item(id="new", **updates), history, now=NOW)


class ReviewTests(unittest.TestCase):
    def test_window(self):
        self.assertTrue(check(item(1800))["is_potential_duplicate"])
        for age in (1801, -1):
            self.assertFalse(check(item(age))["is_potential_duplicate"])

    def test_distance(self):
        self.assertTrue(check(item(lat=27.101))["is_potential_duplicate"])
        self.assertFalse(check(item(lat=27.11))["is_potential_duplicate"])

    def test_scope(self):
        for row in [item(region_id="delhi"), item(hazard_type="bridge"),
                    item(data_origin="demo"), item(id="new")]:
            self.assertFalse(check(row)["is_potential_duplicate"])

    def test_closed(self):
        for status in ["resolved", "rejected", "duplicate"]:
            self.assertFalse(check(item(verification_status=status))["is_potential_duplicate"])

    def test_independent_accounts(self):
        result = check(item(reporter_id="B"), item(id="2", reporter_id="B"),
                       item(id="3", reporter_id="C"))
        self.assertEqual(result["nearby_confirmations"], 2)
        self.assertEqual(result["recommended_stage"], "submitted")

    def test_bad_time(self):
        for value in ["broken", "2026-01-10T00:00:00", item(90000)["created_at"]]:
            self.assertFalse(check(created_at=value)["timestamp_valid"])
            self.assertFalse(check(item(created_at=value))["is_potential_duplicate"])

    def test_gps(self):
        for v in [None, 91, float("nan"), "bad"]:
            self.assertFalse(check(item(), lat=v)["gps_valid"])

    def test_unknown_reporter(self):
        self.assertFalse(check(item(reporter_id="guest"), reporter_id="guest")["is_potential_duplicate"])

    def test_sos_priority(self):
        result = check(item(), report_type="SOS")
        self.assertTrue(result["is_potential_duplicate"])
        self.assertEqual(result["action"], "Urgent human review")
        self.assertEqual(check(lat=None, hazard_type="accident")["action"], "Urgent human review")

    def test_burst(self):
        self.assertIn("rapid_repeat", check(item(1), item(300, id="2"))["review_flags"])
        self.assertNotIn("rapid_repeat", check(item(1), item(301, id="2"))["review_flags"])

    def test_retry(self):
        self.assertFalse(check(item(client_report_id="x"), client_report_id="x")["is_potential_duplicate"])

    def test_submission_with_stubbed_services(self):
        modules = {f"raksh_path.{k}": MagicMock() for k in
                   ["core.routing", "core.flood_model", "core.road_graph", "core.workflow_engine", "core.pilot_region",
                    "db.database", "realtime.ws_manager", "regions"]}
        modules["raksh_path.core.workflow_engine"].initialize_report_workflow.return_value = {"workflow_stage": "Reported"}
        modules["raksh_path.core.pilot_region"].resolve_report_region.return_value = "agra"
        modules["raksh_path.db.database"]._ANONYMOUS_REPORTER_IDS = {"", "guest-anon", "citizen_public", "anonymous"}
        db = modules["raksh_path.db.database"]
        db.save_field_report.side_effect = lambda report: report
        modules["raksh_path.regions"].region_manager.get_region.return_value = {}
        db.get_field_reports.return_value = [item(data_origin="demo",
            created_at=(datetime.now(timezone.utc)-timedelta(minutes=1)).isoformat())]
        with patch.dict("sys.modules", modules):
            service = runpy.run_path(str(Path(__file__).resolve().parents[1] /
                                          "raksh_path/core/reporting.py"))
            saved = service["submit_field_report"]("agra", "A", "crew", "citizen",
                "SOS", "waterlogging", lat=27.1, lon=78, data_origin="demo")
        self.assertEqual(saved["verification_status"], "pending")
        self.assertTrue(saved["verification_checks"]["is_potential_duplicate"])
        self.assertEqual(saved["verification_checks"]["action"], "Urgent human review")
        db.save_field_report.assert_called_once()
        db.save_ml_feedback_sample.assert_not_called()

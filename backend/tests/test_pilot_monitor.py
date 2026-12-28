import json
from datetime import datetime, timezone, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock
from urllib.error import HTTPError

from ml.pilot_monitor import atomic, refresh, retry, window_state, check_rules


class Monitor(TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        atomic(self.root / "nh107_review.geojson", {})
        self.now = datetime(2026, 1, 1, tzinfo=timezone.utc)
        self.good = True

    def collect(self, layer, start, get):
        weather = dict(status="available", precipitation_mm=3) if self.good else dict(status="unavailable")
        return dict(start_ist=start.isoformat(), end_ist=(start+timedelta(hours=6)).isoformat(),
                    segments=[dict(segment_id="s", weather=weather, terrain=dict(status="available"))])

    def cycle(self, rules=None):
        self.now += timedelta(minutes=1)
        return refresh(self.root, rules or {}, self.collect, lambda: self.now)

    def test_disabled(self):
        state = self.cycle()
        self.assertEqual(state["flags"], [])
        self.assertTrue((self.root / state["snapshot"]).exists())

    def test_no_duplicate(self):
        rules = {"precipitation_mm": 3}
        self.assertEqual(len(self.cycle(rules)["new_flags"]), 1)
        self.assertEqual(self.cycle(rules)["new_flags"], [])
        self.assertEqual(len((self.root / "monitor_history.jsonl").read_text().splitlines()), 2)

    def test_failed_refresh(self):
        state = self.cycle()
        self.good = False
        failed = self.cycle()
        self.assertEqual(failed["result"], "retained")
        self.assertEqual(state["last_success_utc"], failed["last_success_utc"])
        self.assertEqual(len(list(self.root.glob("nh107_context*.json"))), 1)

    def test_first_failure(self):
        self.good = False
        self.assertEqual(window_state(self.cycle(), self.now), "no_snapshot")

    def test_expired(self):
        self.assertEqual(window_state(self.cycle(), self.now+timedelta(hours=6)), "expired")

    def test_retry(self):
        get = Mock(side_effect=[TimeoutError(), 3])
        self.assertEqual(retry("url", {}, get, Mock()), 3)
        self.assertEqual(get.call_count, 2)

    def test_rate_limit(self):
        get = Mock(side_effect=HTTPError("url",429,"limit",{},None))
        self.assertRaises(HTTPError,retry,"url",{},get,Mock())
        self.assertEqual(get.call_count, 1)

    def test_atomic(self):
        path = self.root / "example.json"
        atomic(path, {"old": True})
        self.assertRaises(ValueError, atomic, path, {"bad": float("nan")})
        self.assertEqual(json.loads(path.read_text()), {"old":True})

    def test_invalid_rules(self):
        for rule in ({"snowfall_cm":-1}, {"peak_gust_kmh":True}, {"status":1}):
            self.assertRaises(ValueError, check_rules, rule)


class Cooldown(TestCase):
    def test_stop_batches(self):
        from ml.pilot_monitor import Gate
        now = datetime.now(timezone.utc)
        req = Mock(side_effect=HTTPError("url",429,"limit",{"Retry-After":"7200"},None))
        gate = Gate(lambda:now,req)
        for _ in range(3):
            self.assertRaises(HTTPError,gate,"url",{})
        self.assertEqual(req.call_count,1)
        self.assertEqual(gate.until,now+timedelta(hours=2))

    def test_old_state_restart_and_release(self):
        from ml.pilot_monitor import scheduled
        now = datetime.now(timezone.utc)
        run = Mock()
        with TemporaryDirectory() as folder:
            path = Path(folder)
            atomic(path/"monitor_state.json", dict(attempt_utc=now.isoformat(), reasons=["HTTP 429"]))
            scheduled(path,{},lambda:now,run)
            run.assert_not_called()
            scheduled(path,{},lambda:now+timedelta(hours=1),run)
            run.assert_called_once()

    def test_recent_snapshot(self):
        from ml.pilot_monitor import cooldown
        now = datetime.now(timezone.utc)
        state = dict(result="published",last_success_utc=now.isoformat(),
                     end_ist=(now+timedelta(hours=6)).isoformat())
        self.assertEqual(cooldown(state),now+timedelta(hours=1))

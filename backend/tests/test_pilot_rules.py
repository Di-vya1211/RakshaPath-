import unittest
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from ml.pilot_corridor import build, PLACES
from raksh_path.core.pilot_status import Decision, assess


def fixture():
    coords = [[79, 30.5+i*.006] for i in range(5)]
    pts = [dict(id=name, geometry=dict(type="Point", coordinates=coords[i*2]),
                properties=dict(tags={})) for i, name in enumerate(PLACES)]
    road = dict(id="way/7", geometry=dict(type="LineString", coordinates=coords),
                properties=dict(tags=dict(highway="trunk", ref="NH107", bridge="yes"),
                                node_ids=list(range(5))))
    return dict(features=pts+[road], anchor_candidates={n:[n] for n in PLACES},
                attribution="test", osm_base_time="test")


class Corridor(unittest.TestCase):
    def test_chain(self):
        rows = build(fixture())["features"]
        self.assertEqual(len(rows), 4)
        self.assertEqual(len({f["id"] for f in rows}), 4)
        for f in rows:
            self.assertEqual(f["properties"]["status"], "UNKNOWN")
            self.assertLessEqual(f["properties"]["length_m"], 1000)
        for a, b in zip(rows, rows[1:]):
            self.assertEqual(a["geometry"]["coordinates"][-1], b["geometry"]["coordinates"][0])

    def test_reverse(self):
        d = fixture()
        d["features"][-1]["geometry"]["coordinates"].reverse()
        d["features"][-1]["properties"]["node_ids"].reverse()
        self.assertEqual(build(d), build(fixture()))

    def test_missing(self):
        d = fixture()
        d["anchor_candidates"][PLACES[1]] = []
        self.assertRaises(ValueError, build, d)

    def test_gap(self):
        d = fixture()
        d["features"][1]["geometry"]["coordinates"] = [79.1, 30.6]
        self.assertRaises(ValueError, build, d)

    def test_disconnect(self):
        d = fixture()
        d["features"].append(dict(id="way/9", geometry=dict(type="LineString",
            coordinates=[[79,30.55],[79,30.551]]), properties=dict(
            tags=dict(highway="trunk",ref="NH107"), node_ids=[9,10])))
        self.assertRaises(ValueError, build, d)


class Rules(unittest.TestCase):
    def setUp(self):
        self.t = datetime(2026, 1, 1, tzinfo=timezone.utc)
        self.age = timedelta(minutes=10)
        self.d = Decision("e", "a", "OPEN", self.t, self.t+self.age, "desk", "operator")

    def run_check(self, *events, **kwargs):
        args = dict(now=self.t, max_age=self.age, authorized=lambda d: d.operator=="operator")
        args.update(kwargs)
        return assess("a", events, **args)

    def test_watch_only(self):
        r = self.run_check(watch=True)
        self.assertTrue(r["watch"])
        self.assertEqual(r["status"], "UNKNOWN")

    def test_all_states(self):
        for state in ("OPEN", "CAUTION", "CLOSED", "UNKNOWN"):
            r = self.run_check(replace(self.d,status=state))
            self.assertEqual(r["status"],state)
            self.assertFalse(r["dispatch_allowed"])
            self.assertTrue(r["preview_only"])

    def test_expired(self):
        self.assertEqual(self.run_check(self.d, now=self.d.expires_at)["status"], "UNKNOWN")

    def test_no_fallback(self):
        old = replace(self.d,event_id="old",status="CLOSED",verified_at=self.t-self.age,expires_at=self.t)
        self.assertEqual(self.run_check(old,self.d)["status"], "UNKNOWN")

    def test_auth(self):
        self.assertEqual(self.run_check(self.d,authorized=None)["status"], "UNKNOWN")
        self.assertEqual(self.run_check(replace(self.d,operator="other"))["status"], "UNKNOWN")

    def test_invalid(self):
        for change in [dict(verified_at=self.t.replace(tzinfo=None)),dict(source=" "),
                       dict(verified_at=self.t+timedelta(seconds=2)),dict(segment_id="b"),
                       dict(expires_at=self.t+2*self.age)]:
            self.assertEqual(self.run_check(replace(self.d,**change))["status"],"UNKNOWN")

    def test_conflicts_and_duplicates(self):
        self.assertEqual(self.run_check(self.d,self.d)["status"], "OPEN")
        for event in ("e","f"):
            self.assertEqual(self.run_check(self.d,replace(self.d,event_id=event,status="CLOSED"))["status"],"UNKNOWN")

import asyncio
import unittest
from unittest.mock import patch
from datetime import datetime, timedelta, timezone
from raksh_path.core.segment_review import review_segment, inspect_point

NOW = datetime(2026, 1, 1, tzinfo=timezone.utc)


def event(kind, source, **extra):
    item = dict(segment_id='A', kind=kind, source_id=source, is_synthetic=False,
                observed_at=NOW.isoformat(), expires_at=(NOW+timedelta(minutes=30)).isoformat())
    return {**item, **extra}


class Checks(unittest.TestCase):
    def check(self, expected, *rows):
        self.assertEqual(review_segment('A', rows, now=NOW)['risk_category'], expected)

    def test_unknown(self):
        self.check('GREY')

    def test_wrong_road(self):
        self.check('GREY', event('closure','official_road_closure',segment_id='B'))

    def test_clear(self):
        self.check('GREEN', event('checked_clear','field_verification'))

    def test_caution(self):
        self.check('YELLOW', event('caution','imd_weather'))

    def test_report(self):
        self.check('ORANGE', event('report','citizen_report'),event('checked_clear','field_verification'))

    def test_precedence(self):
        self.check('RED', event('report','citizen_report'),event('closure','official_road_closure'))

    def test_expiry(self):
        self.check('GREY',event('closure','official_road_closure',expires_at=NOW.isoformat()),
                   event('checked_clear','field_verification'))

    def test_untrusted(self):
        self.check('GREY',event('checked_clear','citizen_report'))

    def test_invalid(self):
        for args in [dict(is_synthetic=True),dict(observed_at='2026-01-01T00:00'),
                     dict(observed_at='2026-01-02T01:00Z'),dict(observed_at='2025-12-29T10:00Z')]:
            self.check('GREY',event('checked_clear','field_verification',**args))

    def test_point(self):
        with patch('raksh_path.core.segment_review.fetch_features',return_value={'feature_count':14}):
            self.assertEqual(asyncio.run(inspect_point(27,78))['risk_category'],'GREY')

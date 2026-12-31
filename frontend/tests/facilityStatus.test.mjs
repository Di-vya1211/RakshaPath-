import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HOSPITAL_BED_MAX_AGE_MS,
  SHELTER_CAPACITY_MAX_AGE_MS,
  resolveHospitalCapacity,
  resolveShelterCapacity,
  resolveFacilityPhone,
} from '../src/api/facilityStatus.mjs';

const NOW = Date.parse('2026-12-28T12:00:00Z');

test('separate expiry constants are 1 h for hospital beds and 6 h for shelter capacity', () => {
  assert.equal(HOSPITAL_BED_MAX_AGE_MS, 3600000);
  assert.equal(SHELTER_CAPACITY_MAX_AGE_MS, 21600000);
});

test('demo/unverified hospital never displays seed bed counts as available', () => {
  const res = resolveHospitalCapacity(
    {
      name: 'KGMU',
      beds_trauma_avail: 36,
      beds_icu_avail: 44,
      beds_general_avail: 175,
      bed_availability_verified: false,
      bed_availability_source: 'demonstration_seed',
      capacity_as_of: '2026-12-28T11:45:00Z',
    },
    NOW,
    'en'
  );
  assert.equal(res.isDemo, true);
  assert.equal(res.isVerifiedLive, false);
  assert.equal(res.bedsTrauma, 'Unknown');
  assert.equal(res.bedsIcu, 'Unknown');
  assert.equal(res.bedsGeneral, 'Unknown');
  assert.equal(res.statusLabel, 'Unknown');
  assert.match(res.sourceLabel, /DEMO/i);
  assert.match(res.lastUpdatedLabel, /15m ago/);
});

test('verified hospital beds stay valid within 1 hour and preserve 0 counts', () => {
  const res = resolveHospitalCapacity(
    {
      beds_trauma_avail: 0,
      beds_icu_avail: 3,
      beds_general_avail: 12,
      bed_availability_verified: true,
      bed_availability_source: 'authorized_hmis',
      last_verified_at: '2026-12-28T11:30:00Z',
    },
    NOW,
    'en'
  );
  assert.equal(res.isVerifiedLive, true);
  assert.equal(res.bedsTrauma, 0);
  assert.equal(res.bedsIcu, 3);
  assert.equal(res.bedsGeneral, 12);
  assert.equal(res.sourceLabel, 'Authorized HMIS');
  assert.match(res.lastUpdatedLabel, /30m ago/);
});

test('verified hospital beds older than 1 hour, missing, invalid, or future become Unknown', () => {
  const base = {
    beds_trauma_avail: 5,
    beds_icu_avail: 2,
    beds_general_avail: 10,
    bed_availability_verified: true,
    bed_availability_source: 'authorized_hmis',
  };

  const old = resolveHospitalCapacity({ ...base, last_verified_at: '2026-12-28T10:59:00Z' }, NOW, 'en');
  assert.equal(old.isExpired, true);
  assert.equal(old.bedsTrauma, 'Unknown');
  assert.equal(old.statusLabel, 'Unknown');

  const missing = resolveHospitalCapacity({ ...base }, NOW, 'hi');
  assert.equal(missing.bedsIcu, 'अज्ञात');
  assert.match(missing.lastUpdatedLabel, /अज्ञात/);

  const invalid = resolveHospitalCapacity({ ...base, last_verified_at: 'not-a-date' }, NOW, 'en');
  assert.equal(invalid.bedsGeneral, 'Unknown');
  assert.match(invalid.lastUpdatedLabel, /invalid/i);

  const future = resolveHospitalCapacity({ ...base, last_verified_at: '2026-12-28T13:00:00Z' }, NOW, 'en');
  assert.equal(future.bedsTrauma, 'Unknown');
  assert.match(future.lastUpdatedLabel, /future/i);

  const explicitExpired = resolveHospitalCapacity(
    { ...base, last_verified_at: '2026-12-28T11:50:00Z', expires_at: '2026-12-28T11:55:00Z' },
    NOW,
    'en'
  );
  assert.equal(explicitExpired.isExpired, true);
  assert.equal(explicitExpired.bedsTrauma, 'Unknown');
});

test('shelter capacity uses 6-hour expiry and hides demo OPEN/numbers', () => {
  const demo = resolveShelterCapacity(
    {
      name: 'Demo Camp',
      status: 'OPEN (DEMO)',
      capacity_available: 120,
      capacity_total: 200,
      is_live_verified: false,
      updated_at: '2026-12-28T11:30:00Z',
    },
    NOW,
    'en'
  );
  assert.equal(demo.isDemo, true);
  assert.equal(demo.statusLabel, 'Unknown');
  assert.equal(demo.capacityAvailable, 'Unknown');
  assert.equal(demo.capacityTotal, 'Unknown');

  // 4 hours old -> valid for shelter (6 h TTL)
  const fresh4h = resolveShelterCapacity(
    {
      status: 'open',
      capacity_available: 0,
      capacity_total: 200,
      is_live_verified: true,
      source: 'district_registry',
      updated_at: '2026-12-28T08:00:00Z',
    },
    NOW,
    'en'
  );
  assert.equal(fresh4h.isVerifiedLive, true);
  assert.equal(fresh4h.statusLabel, 'Open');
  assert.equal(fresh4h.capacityAvailable, 0);
  assert.equal(fresh4h.capacityTotal, 200);

  // 6h 1m old -> expired to Unknown
  const old = resolveShelterCapacity(
    {
      status: 'open',
      capacity_available: 50,
      capacity_total: 200,
      is_live_verified: true,
      source: 'district_registry',
      updated_at: '2026-12-28T05:59:00Z',
    },
    NOW,
    'hi'
  );
  assert.equal(old.isExpired, true);
  assert.equal(old.statusLabel, 'अज्ञात');
  assert.equal(old.capacityAvailable, 'अज्ञात');
});

test('unverified facility phone numbers hide call button while 112/108 stay allowed', () => {
  const unverified = resolveFacilityPhone({ phone: '0522-1234567' });
  assert.equal(unverified.hasNumber, true);
  assert.equal(unverified.verified, false);
  assert.equal(unverified.showCallButton, false);

  const verified = resolveFacilityPhone({ phone: '0522-1234567', phone_verified: true });
  assert.equal(verified.verified, true);
  assert.equal(verified.showCallButton, true);

  const helpline = resolveFacilityPhone({ contact: '1077' });
  assert.equal(helpline.verified, true);
  assert.equal(helpline.showCallButton, true);
});

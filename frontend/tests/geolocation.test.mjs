import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyGpsQuality,
  getGpsRecoveryHint,
  GPS_STALE_AFTER_MS,
} from '../src/api/geolocation.js';

test('classifyGpsQuality labels strong high-accuracy GPS correctly', () => {
  const now = 1_000_000;
  const q = classifyGpsQuality({
    accuracy_m: 12,
    timestamp: now - 2000,
    mode: 'high_accuracy',
    state: 'locked',
    nowMs: now,
  });
  assert.equal(q.level, 'good');
  assert.equal(q.isWeak, false);
  assert.equal(q.isStale, false);
  assert.match(q.label, /±12m/);
});

test('classifyGpsQuality distinguishes network fallback and weak accuracy', () => {
  const now = 1_000_000;
  const fair = classifyGpsQuality({
    accuracy_m: 50,
    timestamp: now - 1000,
    mode: 'network_fallback',
    state: 'locked',
    nowMs: now,
  });
  assert.equal(fair.level, 'fair');
  assert.match(fair.label, /Network\/Wi-Fi/);

  const weak = classifyGpsQuality({
    accuracy_m: 180,
    timestamp: now - 1000,
    mode: 'high_accuracy',
    state: 'locked',
    nowMs: now,
  });
  assert.equal(weak.level, 'weak');
  assert.equal(weak.isWeak, true);
});

test('classifyGpsQuality flags stale fixes and permission errors', () => {
  const now = 1_000_000;
  const stale = classifyGpsQuality({
    accuracy_m: 10,
    timestamp: now - (GPS_STALE_AFTER_MS + 5000),
    mode: 'high_accuracy',
    state: 'locked',
    nowMs: now,
  });
  assert.equal(stale.level, 'stale');
  assert.equal(stale.isStale, true);
  assert.equal(stale.isWeak, true);

  const denied = classifyGpsQuality({ state: 'denied' });
  assert.equal(denied.level, 'denied');
  assert.equal(denied.isWeak, true);
  assert.match(getGpsRecoveryHint('denied'), /Allow/i);
  assert.match(getGpsRecoveryHint('timeout'), /outdoors/i);
});

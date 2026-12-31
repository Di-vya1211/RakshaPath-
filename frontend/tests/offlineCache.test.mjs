import test from 'node:test';
import assert from 'node:assert/strict';
import {
  saveRoadStatusCache,
  loadRoadStatusCache,
  saveNh107CorridorCache,
  loadNh107CorridorCache,
} from '../src/api/offlineCache.mjs';
import { resolveSegmentStatus } from '../src/api/roadStatus.mjs';
import { normalizeCorridorCollection } from '../src/api/nh107Corridor.mjs';

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

test('road status cache saves real data, rejects DEMO, and still expires old OPEN to unknown', () => {
  const store = makeMemoryStorage();
  const savedAtMs = Date.parse('2026-12-28T10:00:00Z');

  assert.equal(
    saveRoadStatusCache([{ segment_id: 'UK-GUP-SON', status: 'open', is_demo: true }], { nowMs: savedAtMs, storage: store }),
    false
  );
  assert.equal(loadRoadStatusCache(store), null);

  assert.equal(
    saveRoadStatusCache(
      [{ segment_id: 'UK-GUP-SON', status: 'open', updated_at: '2026-12-28T09:30:00Z', is_demo: false }],
      { nowMs: savedAtMs, storage: store }
    ),
    true
  );

  const cached = loadRoadStatusCache(store);
  assert.equal(cached.savedAt, '2026-12-28T10:00:00.000Z');

  // Re-evaluate 3 hours later -> must expire to unknown!
  const later = Date.parse('2026-12-28T13:00:00Z');
  const resolved = resolveSegmentStatus(cached.segments[0], { nowMs: later });
  assert.equal(resolved.effectiveStatus, 'unknown');
  assert.equal(resolved.isExpired, true);
});

test('NH107 corridor cache saves FeatureCollection, rejects DEMO, and expires saved weather past end_ist', () => {
  const store = makeMemoryStorage();
  const doc = {
    type: 'FeatureCollection',
    corridor: 'NH107',
    preview_only: true,
    dispatch_allowed: false,
    context: {
      status: 'loaded',
      forecast_window: 'in_window',
      start_ist: '2026-12-28T18:30:00+05:30',
      end_ist: '2026-12-29T00:30:00+05:30',
    },
    features: [
      {
        type: 'Feature',
        id: 'NH107-1',
        geometry: { type: 'LineString', coordinates: [[79.08, 30.52], [79.09, 30.53]] },
        properties: {
          segment_id: 'NH107-1',
          leg: 'Guptkashi-Sonprayag',
          status: 'UNKNOWN',
          preview_only: true,
          dispatch_allowed: false,
          weather: { status: 'available', precipitation_mm: 2.5 },
          terrain: { status: 'available', elevation_m: 1400 },
        },
      },
    ],
  };

  assert.equal(saveNh107CorridorCache(doc, { nowMs: Date.parse('2026-12-28T15:00:00Z'), storage: store }), true);
  const cached = loadNh107CorridorCache(store);
  assert.ok(cached);
  assert.equal(cached.savedAt, '2026-12-28T15:00:00.000Z');

  // Re-normalize after end_ist -> weather must flip to expired & status stays UNKNOWN
  const afterEnd = Date.parse('2026-12-28T20:00:00Z'); // 01:30 IST next day
  const norm = normalizeCorridorCollection(cached.doc, afterEnd);
  assert.equal(norm.ok, true);
  assert.equal(norm.context.isExpired, true);
  assert.equal(norm.features[0].properties.effective_status, 'UNKNOWN');
  assert.equal(norm.features[0].properties.weather.status, 'expired');

  // Rejects DEMO feature
  const demoDoc = {
    ...doc,
    features: [{ ...doc.features[0], properties: { ...doc.features[0].properties, is_demo: true } }],
  };
  assert.equal(saveNh107CorridorCache(demoDoc, { storage: store }), false);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NH107_STATUS_COLORS,
  resolveNh107SegmentStatus,
  summarizeNh107LegStatus,
  resolveNh107Context,
  normalizeWeatherSnapshot,
  normalizeCorridorCollection,
  fetchNh107Segments,
  fetchNh107SegmentById,
} from '../src/api/nh107Corridor.mjs';

const NOW = Date.parse('2026-12-28T15:00:00Z'); // 20:30 IST

function makeFeature(id, overrides = {}) {
  return {
    type: 'Feature',
    id,
    geometry: {
      type: 'LineString',
      coordinates: [
        [79.08275, 30.52783],
        [79.08501, 30.53344],
      ],
    },
    properties: {
      segment_id: id,
      leg: 'Guptkashi-Sonprayag',
      length_m: 968.96,
      bridge_tag: null,
      status: 'UNKNOWN',
      preview_only: true,
      dispatch_allowed: false,
      verified_at: null,
      expires_at: null,
      verified_source: null,
      weather: {
        status: 'available',
        precipitation_mm: 0,
        snowfall_cm: 0,
        peak_sampled_wind_kmh: 3.6,
        peak_gust_kmh: 27.7,
        grid_km: 6.58,
      },
      terrain: {
        status: 'available',
        elevation_m: 1434,
        slope_deg: 29.29,
        local_relief_m: 147,
      },
      ...overrides,
    },
  };
}

const VALID_CTX = {
  status: 'loaded',
  forecast_window: 'in_window',
  requested_utc: '2026-12-28T12:54:50Z',
  start_ist: '2026-12-28T18:30:00+05:30',
  end_ist: '2026-12-29T00:30:00+05:30',
  source: 'Open-Meteo and Copernicus GLO-90',
};

test('preview_only, demo, missing, unrecognised, and stale statuses stay grey UNKNOWN', () => {
  const preview = resolveNh107SegmentStatus(
    { status: 'OPEN', preview_only: true, verified_source: 'BRO', verified_at: '2026-12-28T14:30:00Z' },
    NOW
  );
  assert.equal(preview.status, 'UNKNOWN');
  assert.equal(preview.color, NH107_STATUS_COLORS.UNKNOWN);

  const demo = resolveNh107SegmentStatus(
    { status: 'OPEN', preview_only: false, is_demo: true, verified_source: 'DEMO', verified_at: '2026-12-28T14:30:00Z' },
    NOW
  );
  assert.equal(demo.status, 'UNKNOWN');

  const unrec = resolveNh107SegmentStatus(
    { status: 'CLEAR', preview_only: false, verified_source: 'BRO', verified_at: '2026-12-28T14:30:00Z' },
    NOW
  );
  assert.equal(unrec.status, 'UNKNOWN');

  const noSource = resolveNh107SegmentStatus(
    { status: 'OPEN', preview_only: false, verified_source: null, verified_at: '2026-12-28T14:30:00Z' },
    NOW
  );
  assert.equal(noSource.status, 'UNKNOWN');

  const stale = resolveNh107SegmentStatus(
    { status: 'OPEN', preview_only: false, verified_source: 'BRO', verified_at: '2026-12-28T12:00:00Z' },
    NOW
  );
  assert.equal(stale.status, 'UNKNOWN');
  assert.equal(stale.reason, 'expired');

  const validOpen = resolveNh107SegmentStatus(
    { status: 'OPEN', preview_only: false, verified_source: 'BRO', verified_at: '2026-12-28T14:30:00Z' },
    NOW
  );
  assert.equal(validOpen.status, 'OPEN');
  assert.equal(validOpen.color, NH107_STATUS_COLORS.OPEN);
});

test('leg summary never shows OPEN when any segment is UNKNOWN, CAUTION, or CLOSED', () => {
  assert.equal(summarizeNh107LegStatus([]), 'UNKNOWN');
  assert.equal(
    summarizeNh107LegStatus([
      { properties: { effective_status: 'OPEN' } },
      { properties: { effective_status: 'UNKNOWN' } },
    ]),
    'UNKNOWN'
  );
  assert.equal(
    summarizeNh107LegStatus([
      { properties: { effective_status: 'OPEN' } },
      { properties: { effective_status: 'CAUTION' } },
    ]),
    'CAUTION'
  );
  assert.equal(
    summarizeNh107LegStatus([
      { properties: { effective_status: 'OPEN' } },
      { properties: { effective_status: 'CLOSED' } },
    ]),
    'CLOSED'
  );
  assert.equal(
    summarizeNh107LegStatus([
      { properties: { effective_status: 'OPEN' } },
      { properties: { effective_status: 'OPEN' } },
    ]),
    'OPEN'
  );
});

test('expired and invalid weather context never present saved weather as current', () => {
  const afterEnd = Date.parse('2026-12-28T20:00:00Z'); // 01:30 IST next day (after end_ist)
  const expCtx = resolveNh107Context(VALID_CTX, afterEnd);
  assert.equal(expCtx.isExpired, true);
  assert.equal(expCtx.forecastWindow, 'expired');
  const expWeather = normalizeWeatherSnapshot({ status: 'available', precipitation_mm: 5.2 }, expCtx);
  assert.equal(expWeather.status, 'expired');
  assert.equal(expWeather.precipitationMm, undefined);
  assert.equal(expWeather.endIst, VALID_CTX.end_ist);

  const invalidCtx = resolveNh107Context({ status: 'invalid' }, NOW);
  assert.equal(invalidCtx.isInvalid, true);
  assert.equal(normalizeWeatherSnapshot({ status: 'available', precipitation_mm: 1 }, invalidCtx).status, 'invalid');

  const missingCtx = resolveNh107Context({ status: 'missing' }, NOW);
  assert.equal(missingCtx.status, 'missing');
  assert.equal(normalizeWeatherSnapshot({ status: 'available', precipitation_mm: 1 }, missingCtx).status, 'unavailable');

  // Fresh context preserves 0 mm / 0 cm
  const okCtx = resolveNh107Context(VALID_CTX, NOW);
  const okWeather = normalizeWeatherSnapshot({ status: 'available', precipitation_mm: 0, snowfall_cm: 0 }, okCtx);
  assert.equal(okWeather.status, 'available');
  assert.equal(okWeather.precipitationMm, 0);
  assert.equal(okWeather.snowfallCm, 0);
});

test('normalizeCorridorCollection uses features[].id, keeps [lon, lat], rejects invalid geometry, and preserves bridge count', () => {
  const doc = {
    type: 'FeatureCollection',
    corridor: 'NH107',
    preview_only: true,
    dispatch_allowed: false,
    context: VALID_CTX,
    features: [
      makeFeature('NH107-1', { bridge_tag: 'yes', status: 'OPEN' }),
      makeFeature('NH107-2', { leg: 'Sonprayag-Gaurikund', bridge_tag: null }),
      makeFeature('NH107-1', { bridge_tag: 'no' }), // duplicate id dropped
      { type: 'Feature', id: 'NH107-bad', geometry: { type: 'LineString', coordinates: [[999, 30.5], [79.1, 30.5]] }, properties: {} },
    ],
  };
  const out = normalizeCorridorCollection(doc, NOW);
  assert.equal(out.ok, true);
  assert.equal(out.segmentCount, 2);
  assert.equal(out.bridgeCount, 1);
  assert.equal(out.unknownCount, 2); // OPEN stayed UNKNOWN because preview_only=true
  assert.equal(out.features[0].id, 'NH107-1');
  assert.deepEqual(out.features[0].geometry.coordinates[0], [79.08275, 30.52783]);
  assert.equal(out.legSummaries.find((l) => l.leg === 'Guptkashi-Sonprayag').status, 'UNKNOWN');
});

test('fetch helpers map 503 and 404 cleanly', async () => {
  const orig = globalThis.fetch;
  try {
    globalThis.fetch = async () => ({ ok: false, status: 503 });
    const res503 = await fetchNh107Segments({ nowMs: NOW });
    assert.equal(res503.ok, false);
    assert.equal(res503.error, 'geometry_unavailable');

    globalThis.fetch = async () => ({ ok: false, status: 404 });
    const res404 = await fetchNh107SegmentById('NH107-missing', { nowMs: NOW });
    assert.equal(res404.ok, false);
    assert.equal(res404.error, 'not_found');
  } finally {
    globalThis.fetch = orig;
  }
});

test('normalizeCorridorCollection preserves dataset_sha256 on collection and features without altering status rules', () => {
  const doc = {
    type: 'FeatureCollection',
    corridor: 'NH107',
    preview_only: true,
    dataset_sha256: 'abc123def456',
    context: VALID_CTX,
    features: [
      makeFeature('NH107-1', { dataset_sha256: 'abc123def456', status: 'OPEN' }),
      makeFeature('NH107-2', { dataset_sha256: '   ' }),
    ],
  };
  const out = normalizeCorridorCollection(doc, NOW);
  assert.equal(out.ok, true);
  assert.equal(out.datasetSha256, 'abc123def456');
  assert.equal(out.features[0].properties.dataset_sha256, 'abc123def456');
  assert.equal(out.features[1].properties.dataset_sha256, null);
  assert.equal(out.features[0].properties.effective_status, 'UNKNOWN');
});

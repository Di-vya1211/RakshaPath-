import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SEGMENT_EXPIRY_MS,
  GUPTKASHI_CORRIDOR_ID,
  getDefaultUnknownSegments,
  resolveSegmentStatus,
  summarizeCorridorStatus,
  buildDemoCorridorSegments,
  fetchCorridorStatus,
  formatRelativeTime,
  formatRoadUpdatedAt,
} from '../src/api/roadStatus.mjs';

const NOW = Date.parse('2026-12-28T10:00:00Z');

test('default expiry constant is 2 hours and default segments are Unknown', () => {
  assert.equal(DEFAULT_SEGMENT_EXPIRY_MS, 2 * 60 * 60 * 1000);
  const segs = getDefaultUnknownSegments();
  assert.equal(segs.length, 2);
  assert.equal(segs[0].segment_id, 'UK-GUP-SON');
  assert.equal(segs[1].segment_id, 'UK-SON-GAU');
  for (const s of segs) {
    const r = resolveSegmentStatus(s, { nowMs: NOW });
    assert.equal(r.effectiveStatus, 'unknown');
    assert.equal(r.is_demo, false);
  }
  assert.equal(summarizeCorridorStatus(segs.map((s) => resolveSegmentStatus(s, { nowMs: NOW }))), 'unknown');
});

test('fresh Open, Caution, and Closed statuses resolve accurately', () => {
  const recent = new Date(NOW - 30 * 60 * 1000).toISOString();
  for (const status of ['open', 'caution', 'closed', 'unknown']) {
    const res = resolveSegmentStatus(
      { segment_id: 'UK-GUP-SON', status, source_name: 'BRO', updated_at: recent },
      { nowMs: NOW }
    );
    assert.equal(res.effectiveStatus, status);
    assert.equal(res.isExpired, false);
  }
  // Invalid status value falls back to unknown
  const bad = resolveSegmentStatus(
    { segment_id: 'UK-GUP-SON', status: 'safe', updated_at: recent },
    { nowMs: NOW }
  );
  assert.equal(bad.effectiveStatus, 'unknown');
});

test('old Open status expires to Unknown (both default TTL and explicit expires_at)', () => {
  const oldTs = new Date(NOW - DEFAULT_SEGMENT_EXPIRY_MS - 1000).toISOString();
  const expiredDefault = resolveSegmentStatus(
    { segment_id: 'UK-SON-GAU', status: 'open', source_name: 'Field Crew', updated_at: oldTs },
    { nowMs: NOW }
  );
  assert.equal(expiredDefault.effectiveStatus, 'unknown');
  assert.equal(expiredDefault.isExpired, true);
  assert.equal(expiredDefault.reason, 'expired_to_unknown');

  const freshTs = new Date(NOW - 30 * 60 * 1000).toISOString();
  const pastExp = new Date(NOW - 60 * 1000).toISOString();
  const expiredExplicit = resolveSegmentStatus(
    { segment_id: 'UK-SON-GAU', status: 'open', updated_at: freshTs, expires_at: pastExp },
    { nowMs: NOW }
  );
  assert.equal(expiredExplicit.effectiveStatus, 'unknown');
  assert.equal(expiredExplicit.isExpired, true);
});

test('missing, invalid, or future timestamps always resolve to Unknown', () => {
  const missing = resolveSegmentStatus({ segment_id: 'UK-GUP-SON', status: 'open' }, { nowMs: NOW });
  assert.equal(missing.effectiveStatus, 'unknown');
  assert.equal(missing.reason, 'missing_or_invalid_timestamp');

  const invalid = resolveSegmentStatus(
    { segment_id: 'UK-GUP-SON', status: 'open', updated_at: 'not-a-date' },
    { nowMs: NOW }
  );
  assert.equal(invalid.effectiveStatus, 'unknown');
  assert.equal(invalid.reason, 'missing_or_invalid_timestamp');

  const future = resolveSegmentStatus(
    { segment_id: 'UK-GUP-SON', status: 'open', updated_at: new Date(NOW + 60_000).toISOString() },
    { nowMs: NOW }
  );
  assert.equal(future.effectiveStatus, 'unknown');
  assert.equal(future.reason, 'future_timestamp');

  const invalidExpiry = resolveSegmentStatus(
    {
      segment_id: 'UK-GUP-SON',
      status: 'open',
      updated_at: new Date(NOW - 60_000).toISOString(),
      expires_at: 'bad-expiry',
    },
    { nowMs: NOW }
  );
  assert.equal(invalidExpiry.effectiveStatus, 'unknown');
  assert.equal(invalidExpiry.reason, 'invalid_expiry_timestamp');
});

test('rainfall fields never affect road status', () => {
  const recent = new Date(NOW - 10 * 60 * 1000).toISOString();
  const r1 = resolveSegmentStatus(
    { segment_id: 'UK-GUP-SON', status: 'unknown', updated_at: recent, daily_rain_estimate_mm: 0 },
    { nowMs: NOW }
  );
  assert.equal(r1.effectiveStatus, 'unknown');

  const r2 = resolveSegmentStatus(
    { segment_id: 'UK-GUP-SON', status: 'open', updated_at: recent, daily_rain_estimate_mm: 999 },
    { nowMs: NOW }
  );
  assert.equal(r2.effectiveStatus, 'open');
});

test('corridor summary is conservative (never open if any segment is unknown)', () => {
  assert.equal(
    summarizeCorridorStatus([{ effectiveStatus: 'open' }, { effectiveStatus: 'unknown' }]),
    'unknown'
  );
  assert.equal(
    summarizeCorridorStatus([{ effectiveStatus: 'open' }, { effectiveStatus: 'caution' }]),
    'caution'
  );
  assert.equal(
    summarizeCorridorStatus([{ effectiveStatus: 'unknown' }, { effectiveStatus: 'closed' }]),
    'closed'
  );
  assert.equal(
    summarizeCorridorStatus([{ effectiveStatus: 'open' }, { effectiveStatus: 'open' }]),
    'open'
  );
});

test('DEMO segments are off by default, blocked in live mode, and visibly labelled DEMO', () => {
  assert.equal(buildDemoCorridorSegments(), null);
  assert.equal(
    buildDemoCorridorSegments({ operatingMode: 'live', enabled: true, nowMs: NOW }),
    null
  );
  const demo = buildDemoCorridorSegments({ preset: 'expired_and_caution', enabled: true, nowMs: NOW });
  assert.equal(demo.length, 2);
  assert.ok(demo.every((s) => s.is_demo === true));
  assert.match(demo[0].source_name, /DEMO/);
  const resolved = demo.map((s) => resolveSegmentStatus(s, { nowMs: NOW }));
  assert.equal(resolved[0].effectiveStatus, 'caution');
  assert.equal(resolved[1].effectiveStatus, 'unknown');
  assert.equal(resolved[1].isExpired, true);
});

test('fetchCorridorStatus falls back to Unknown on error and strips weather fields', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  const fallback = await fetchCorridorStatus(GUPTKASHI_CORRIDOR_ID);
  assert.equal(fallback.source, 'unavailable');
  assert.equal(fallback.segments[0].status, 'unknown');

  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      segments: [
        {
          segment_id: 'UK-GUP-SON',
          from_name: 'Guptkashi',
          to_name: 'Sonprayag',
          status: 'caution',
          source_name: 'BRO',
          updated_at: new Date(NOW - 60000).toISOString(),
          daily_rain_estimate_mm: 55,
        },
      ],
    })
  );
  const live = await fetchCorridorStatus(GUPTKASHI_CORRIDOR_ID);
  assert.equal(live.source, 'live');
  assert.equal('daily_rain_estimate_mm' in live.segments[0], false);
});

test('Hindi DEMO source text and relative timestamps format accurately', () => {
  const demo = buildDemoCorridorSegments({ preset: 'expired_and_caution', enabled: true, nowMs: NOW });
  assert.match(demo[0].source_name_hi, /^DEMO/);
  assert.match(demo[0].source_name_hi, /[\u0900-\u097F]/);

  const m30 = new Date(NOW - 30 * 60 * 1000).toISOString();
  const h1 = new Date(NOW - 60 * 60 * 1000).toISOString();
  const h3 = new Date(NOW - 3 * 60 * 60 * 1000).toISOString();
  const future = new Date(NOW + 10 * 60 * 1000).toISOString();

  assert.equal(formatRelativeTime(m30, { lang: 'en', nowMs: NOW }), '30m ago');
  assert.equal(formatRelativeTime(h3, { lang: 'en', nowMs: NOW }), '3h ago');
  assert.equal(formatRelativeTime(m30, { lang: 'hi', nowMs: NOW }), '30 मिनट पहले');
  assert.equal(formatRelativeTime(h1, { lang: 'hi', nowMs: NOW }), '1 घंटा पहले');
  assert.equal(formatRelativeTime(h3, { lang: 'hi', nowMs: NOW }), '3 घंटे पहले');
  assert.equal(formatRelativeTime(future, { lang: 'hi', nowMs: NOW }), null);

  assert.match(formatRoadUpdatedAt(m30, { lang: 'hi', nowMs: NOW }), /IST \(30 मिनट पहले\)$/);
  assert.match(formatRoadUpdatedAt(h3, { lang: 'en', nowMs: NOW }), /IST \(3h ago\)$/);
});

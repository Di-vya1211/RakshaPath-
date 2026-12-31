import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OFFLINE_CHECKIN_QUEUE_KEY,
  normalizeSafetyStatus,
  createCheckinRecord,
  enqueueCheckin,
  loadCheckinQueue,
  removeQueuedCheckin,
  clearOfflineCheckinQueue,
  submitSafetyCheckin,
} from '../src/api/safetyCheckin.mjs';

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    has: (k) => map.has(k),
  };
}

test('queue stores original recorded_at, deduplicates, removes individually, and clears on logout', () => {
  const store = makeMemoryStorage();
  const rec = createCheckinRecord({
    safetyStatus: 'need_help',
    lat: 30.65,
    lon: 79.02,
    note: 'Stranded near bridge',
    recordedAt: '2026-12-28T10:00:00.000Z',
    clientEventId: 'CHK-1',
  });
  enqueueCheckin(rec, store);
  enqueueCheckin(rec, store); // deduplicated
  assert.equal(loadCheckinQueue(store).length, 1);
  assert.equal(loadCheckinQueue(store)[0].recorded_at, '2026-12-28T10:00:00.000Z');
  assert.equal(loadCheckinQueue(store)[0].lat, 30.65);

  const rec2 = createCheckinRecord({ safetyStatus: 'safe', clientEventId: 'CHK-2' });
  enqueueCheckin(rec2, store);
  assert.equal(loadCheckinQueue(store).length, 2);

  removeQueuedCheckin('CHK-1', store);
  assert.equal(loadCheckinQueue(store).length, 1);
  assert.equal(loadCheckinQueue(store)[0].client_event_id, 'CHK-2');

  clearOfflineCheckinQueue(store);
  assert.equal(loadCheckinQueue(store).length, 0);
  assert.equal(store.has(OFFLINE_CHECKIN_QUEUE_KEY), false);
});

test('submitSafetyCheckin sends original recorded_at and never claims emergency notification', async () => {
  let capturedBody = null;
  const mockFetch = async (_url, opts) => {
    capturedBody = JSON.parse(opts.body);
    return {
      ok: true,
      json: async () => ({ success: true, checkin: { checkin_id: 'TRKCHK-ABC123' } }),
    };
  };
  const rec = createCheckinRecord({
    safetyStatus: 'need_help',
    lat: 30.651,
    lon: 79.022,
    recordedAt: '2026-12-28T09:15:00.000Z',
    clientEventId: 'CHK-RETRY',
  });
  const res = await submitSafetyCheckin(rec, { apiBase: 'http://localhost:8000', fetchImpl: mockFetch });
  assert.equal(res.ok, true);
  assert.equal(res.checkinId, 'TRKCHK-ABC123');
  assert.equal(res.emergencyNotified, false);
  assert.equal(capturedBody.recorded_at, '2026-12-28T09:15:00.000Z');
  assert.equal(capturedBody.safety_status, 'NEED_HELP');
  assert.equal(res.safetyStatus, 'NEED_HELP');
});

test('legacy lowercase queued check-ins normalize cleanly, NO_RESPONSE is rejected, and PR #8 flags are preserved', async () => {
  const store = makeMemoryStorage();
  store.setItem(
    OFFLINE_CHECKIN_QUEUE_KEY,
    JSON.stringify([
      {
        client_event_id: 'CHK-LEGACY',
        trail_id: 'guptkashi-sonprayag-gaurikund',
        safety_status: 'need_help',
        lat: 30.65,
        lon: 79.02,
        note: 'Legacy queued entry',
        recorded_at: '2026-12-27T08:00:00.000Z',
      },
    ])
  );
  const loaded = loadCheckinQueue(store);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].safety_status, 'NEED_HELP');
  assert.equal(loaded[0].recorded_at, '2026-12-27T08:00:00.000Z');

  assert.equal(normalizeSafetyStatus('NO_RESPONSE'), null);
  const rejected = await submitSafetyCheckin(
    {
      client_event_id: 'CHK-BAD',
      recorded_at: '2026-12-28T09:00:00.000Z',
      safety_status: 'NO_RESPONSE',
    },
    {
      apiBase: 'http://localhost:8000',
      fetchImpl: async () => {
        throw new Error('should not be called');
      },
    }
  );
  assert.equal(rejected.ok, false);
  assert.equal(rejected.error, 'invalid_status');

  let capturedHeaders = null;
  let capturedBody = null;
  const res = await submitSafetyCheckin(loaded[0], {
    apiBase: 'http://localhost:8000',
    authToken: 'test-token',
    fetchImpl: async (_url, opts) => {
      capturedHeaders = opts.headers;
      capturedBody = JSON.parse(opts.body);
      return {
        ok: true,
        json: async () => ({
          success: true,
          duplicate: true,
          auto_dispatch: false,
          real_dispatch: false,
          is_demo: true,
          message: 'DEMO ONLY: no emergency services have been contacted. If you are in danger, call 112 now.',
          checkin: { checkin_id: 'TRKCHK-DUP1' },
        }),
      };
    },
  });
  assert.equal(capturedHeaders.Authorization, 'Bearer test-token');
  assert.equal(capturedBody.safety_status, 'NEED_HELP');
  assert.equal(capturedBody.recorded_at, '2026-12-27T08:00:00.000Z');
  assert.equal(res.ok, true);
  assert.equal(res.duplicate, true);
  assert.equal(res.autoDispatch, false);
  assert.equal(res.realDispatch, false);
  assert.equal(res.isDemo, true);
  assert.equal(res.emergencyNotified, false);

  const http422 = await submitSafetyCheckin(loaded[0], {
    apiBase: 'http://localhost:8000',
    fetchImpl: async () => ({ ok: false, status: 422 }),
  });
  assert.equal(http422.ok, false);
  assert.equal(http422.status, 422);
  assert.equal(http422.error, 'validation_failed');
});

test('submitSafetyCheckin rejects missing checkin_id, HTTP errors, and network failures honestly', async () => {
  const rec = createCheckinRecord({ safetyStatus: 'safe', clientEventId: 'CHK-FAIL' });

  const noId = await submitSafetyCheckin(rec, {
    apiBase: 'http://localhost:8000',
    fetchImpl: async () => ({ ok: true, json: async () => ({ success: true, checkin: {} }) }),
  });
  assert.equal(noId.ok, false);
  assert.equal(noId.error, 'unconfirmed_response');

  const http500 = await submitSafetyCheckin(rec, {
    apiBase: 'http://localhost:8000',
    fetchImpl: async () => ({ ok: false, status: 500 }),
  });
  assert.equal(http500.ok, false);
  assert.equal(http500.error, 'server_error');

  const offline = await submitSafetyCheckin(rec, {
    apiBase: 'http://localhost:8000',
    fetchImpl: async () => {
      throw new TypeError('Failed to fetch');
    },
  });
  assert.equal(offline.ok, false);
  assert.equal(offline.error, 'network_error');
});

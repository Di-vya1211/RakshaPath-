import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OFFLINE_CHECKIN_QUEUE_KEY,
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
  assert.equal(capturedBody.safety_status, 'need_help');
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

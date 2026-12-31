/**
 * Traveller Safe / Need Help check-in helper with manual-only offline queue.
 *
 * Safety rules:
 * - Reuses existing POST /api/v1/mountain/checkin when reachable.
 * - Never claims a check-in was "sent" to emergency services or contacts.
 *   Only HTTP 2xx with a valid checkin_id is treated as "received by server".
 * - Offline / failed check-ins are queued locally with their original recorded_at
 *   timestamp and displayed as "Not sent yet". No auto-sending — user chooses Retry or Clear.
 * - On Retry, the original recorded_at timestamp is sent with the request.
 * - clearOfflineCheckinQueue() removes all queued entries and GPS coordinates on logout.
 */

import { API_BASE_URL } from './config.mjs';

export const OFFLINE_CHECKIN_QUEUE_KEY = 'rakshapath_offline_safety_checkins';

function getStorage(storage) {
  if (storage) return storage;
  if (typeof localStorage !== 'undefined') return localStorage;
  return null;
}

export const CLIENT_SAFETY_STATUSES = ['SAFE', 'NEED_HELP'];

/**
 * Normalizes client-allowed safety status values to PR #8 uppercase contract.
 * Accepts legacy lowercase 'safe'/'need_help' so existing queued check-ins keep working.
 * Rejects server-only 'NO_RESPONSE' and unrecognized values by returning null.
 */
export function normalizeSafetyStatus(value) {
  const norm = String(value ?? '').trim().toUpperCase();
  return CLIENT_SAFETY_STATUSES.includes(norm) ? norm : null;
}

export function loadCheckinQueue(storage = null) {
  const store = getStorage(storage);
  if (!store) return [];
  try {
    const raw = JSON.parse(store.getItem(OFFLINE_CHECKIN_QUEUE_KEY) || '[]');
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((item) => item && typeof item.client_event_id === 'string')
      .map((item) => {
        const normalized = normalizeSafetyStatus(item.safety_status);
        return normalized ? { ...item, safety_status: normalized } : item;
      });
  } catch {
    return [];
  }
}

export function saveCheckinQueue(items, storage = null) {
  const store = getStorage(storage);
  if (!store) return false;
  try {
    store.setItem(OFFLINE_CHECKIN_QUEUE_KEY, JSON.stringify(Array.isArray(items) ? items : []));
    return true;
  } catch {
    return false;
  }
}

export function clearOfflineCheckinQueue(storage = null) {
  const store = getStorage(storage);
  if (!store) return;
  try {
    store.removeItem(OFFLINE_CHECKIN_QUEUE_KEY);
  } catch { /* ignore storage restrictions */ }
}

export function createCheckinRecord({
  safetyStatus,
  trailId = 'guptkashi-sonprayag-gaurikund',
  lat = null,
  lon = null,
  note = '',
  recordedAt = new Date().toISOString(),
  clientEventId = `CHK-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
} = {}) {
  const status = normalizeSafetyStatus(safetyStatus) || 'SAFE';
  const validLat = typeof lat === 'number' && Number.isFinite(lat) ? lat : null;
  const validLon = typeof lon === 'number' && Number.isFinite(lon) ? lon : null;
  return {
    client_event_id: clientEventId,
    trail_id: trailId,
    safety_status: status,
    lat: validLat,
    lon: validLon,
    note: String(note || '').trim().slice(0, 240),
    recorded_at: recordedAt,
  };
}

export function enqueueCheckin(record, storage = null) {
  const existing = loadCheckinQueue(storage);
  if (existing.some((item) => item.client_event_id === record.client_event_id)) {
    return existing;
  }
  const next = [record, ...existing].slice(0, 25);
  saveCheckinQueue(next, storage);
  return next;
}

export function removeQueuedCheckin(clientEventId, storage = null) {
  const next = loadCheckinQueue(storage).filter((item) => item.client_event_id !== clientEventId);
  saveCheckinQueue(next, storage);
  return next;
}

/**
 * Attempts to submit a single check-in record to POST /api/v1/mountain/checkin.
 * Preserves the original recorded_at timestamp on both initial send and manual Retry.
 * Never auto-retries.
 */
export async function submitSafetyCheckin(
  record,
  { apiBase = API_BASE_URL, fetchImpl = globalThis.fetch, signal, onSlowRequest, timeoutMs = 60000, authToken = null } = {}
) {
  if (!record || !record.client_event_id || !record.recorded_at) {
    return { ok: false, error: 'invalid_record' };
  }
  const normalizedStatus = normalizeSafetyStatus(record.safety_status);
  if (!normalizedStatus) {
    return { ok: false, error: 'invalid_status' };
  }
  let slowTimer = null;
  if (typeof onSlowRequest === 'function') {
    slowTimer = setTimeout(() => onSlowRequest(true), 4000);
  }
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (typeof authToken === 'string' && authToken.trim()) {
      headers.Authorization = `Bearer ${authToken.trim()}`;
    }
    const res = await fetchImpl(`${apiBase}/api/v1/mountain/checkin`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        trail_id: record.trail_id,
        safety_status: normalizedStatus,
        lat: record.lat,
        lon: record.lon,
        note: record.note,
        recorded_at: record.recorded_at,
        client_event_id: record.client_event_id,
      }),
      signal: signal || (typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined),
    });
    if (!res.ok) {
      const error = res.status >= 500 ? 'server_error' : res.status === 422 ? 'validation_failed' : 'request_failed';
      return { ok: false, error, status: res.status };
    }
    const data = await res.json().catch(() => null);
    const checkinId = data?.checkin?.checkin_id;
    if (!data?.success || typeof checkinId !== 'string' || !checkinId.trim()) {
      return { ok: false, error: 'unconfirmed_response' };
    }
    return {
      ok: true,
      checkinId,
      recordedAt: record.recorded_at,
      safetyStatus: normalizedStatus,
      duplicate: Boolean(data.duplicate),
      autoDispatch: Boolean(data.auto_dispatch),
      realDispatch: Boolean(data.real_dispatch),
      isDemo: Boolean(data.is_demo),
      serverMessage: typeof data.message === 'string' ? data.message : null,
      // Explicitly never claim responders or emergency services were notified.
      emergencyNotified: false,
    };
  } catch (err) {
    if (signal?.aborted || err?.name === 'AbortError') {
      return { ok: false, error: 'aborted' };
    }
    return { ok: false, error: 'network_error' };
  } finally {
    if (slowTimer) clearTimeout(slowTimer);
    if (typeof onSlowRequest === 'function') onSlowRequest(false);
  }
}

export function formatCheckinTimeIst(isoTs, lang = 'en') {
  const ms = Date.parse(String(isoTs || ''));
  if (!Number.isFinite(ms)) return lang === 'hi' ? 'अज्ञात समय' : 'Unknown time';
  return `${new Date(ms).toLocaleString(lang === 'hi' ? 'hi-IN' : 'en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  })} IST`;
}

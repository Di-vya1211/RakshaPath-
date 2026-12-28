/**
 * Offline cache for real (non-DEMO) road status and NH107 corridor snapshots.
 *
 * Safety rules:
 * - DEMO data is NEVER saved into the cache.
 * - Every cached entry records `savedAt` (ISO UTC).
 * - Loading from cache does NOT freeze status or weather: callers still re-run
 *   expiry checks against `nowMs` so old road status expires to Unknown and
 *   expired NH107 weather is labelled EXPIRED.
 */

export const ROAD_STATUS_CACHE_KEY = 'rakshapath_cache_road_status_v1';
export const NH107_CORRIDOR_CACHE_KEY = 'rakshapath_cache_nh107_corridor_v1';

function getStorage(storage) {
  if (storage) return storage;
  if (typeof localStorage !== 'undefined') return localStorage;
  return null;
}

function saveEnvelope(key, payload, { nowMs = Date.now(), storage = null } = {}) {
  const store = getStorage(storage);
  if (!store || !payload) return false;
  try {
    store.setItem(
      key,
      JSON.stringify({
        version: 1,
        savedAt: new Date(nowMs).toISOString(),
        payload,
      })
    );
    return true;
  } catch {
    return false;
  }
}

function loadEnvelope(key, storage = null) {
  const store = getStorage(storage);
  if (!store) return null;
  try {
    const raw = JSON.parse(store.getItem(key) || 'null');
    if (!raw || raw.version !== 1 || typeof raw.savedAt !== 'string' || !raw.payload) {
      return null;
    }
    const savedMs = Date.parse(raw.savedAt);
    if (!Number.isFinite(savedMs)) return null;
    return { savedAt: raw.savedAt, savedMs, payload: raw.payload };
  } catch {
    return null;
  }
}

export function saveRoadStatusCache(segments, opts = {}) {
  if (!Array.isArray(segments) || segments.length === 0) return false;
  // Never cache DEMO segments!
  if (segments.some((s) => s?.is_demo === true)) return false;
  return saveEnvelope(ROAD_STATUS_CACHE_KEY, { segments }, opts);
}

export function loadRoadStatusCache(storage = null) {
  const env = loadEnvelope(ROAD_STATUS_CACHE_KEY, storage);
  if (!env || !Array.isArray(env.payload?.segments) || env.payload.segments.length === 0) return null;
  if (env.payload.segments.some((s) => s?.is_demo === true)) return null;
  return { savedAt: env.savedAt, savedMs: env.savedMs, segments: env.payload.segments };
}

export function saveNh107CorridorCache(doc, opts = {}) {
  if (!doc || doc.type !== 'FeatureCollection' || !Array.isArray(doc.features) || doc.features.length === 0) {
    return false;
  }
  if (doc.features.some((f) => f?.properties?.is_demo === true)) return false;
  return saveEnvelope(NH107_CORRIDOR_CACHE_KEY, doc, opts);
}

export function loadNh107CorridorCache(storage = null) {
  const env = loadEnvelope(NH107_CORRIDOR_CACHE_KEY, storage);
  if (!env || env.payload?.type !== 'FeatureCollection' || !Array.isArray(env.payload?.features)) {
    return null;
  }
  if (env.payload.features.some((f) => f?.properties?.is_demo === true)) return null;
  return { savedAt: env.savedAt, savedMs: env.savedMs, doc: env.payload };
}

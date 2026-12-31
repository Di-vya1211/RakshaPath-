/**
 * Read-only NH107 corridor map review helper.
 *
 * Safety invariants:
 * - Segment status comes ONLY from a verified, non-expired, non-preview status field.
 *   Anything missing, unrecognised, stale, demo, or preview_only stays grey UNKNOWN.
 * - Weather and terrain NEVER set or modify road status, routing, or diversions.
 * - Leg summaries are strictly conservative: a leg is NEVER OPEN unless every
 *   segment in that leg is freshly verified OPEN.
 * - Saved weather snapshots that are past end_ist (or marked expired by the API)
 *   are labelled expired with snapshot time — never shown as current.
 * - DEMO road status data must never be mixed into NH107 segments.
 */

import { CORRIDOR_BASE_PATH } from './config.mjs';

export const NH107_STATUS_COLORS = {
  OPEN: '#16A34A',
  CAUTION: '#D97706',
  CLOSED: '#DC2626',
  UNKNOWN: '#6B7280',
};

export const NH107_ALLOWED_STATUSES = ['OPEN', 'CAUTION', 'CLOSED', 'UNKNOWN'];
export const NH107_DEFAULT_VERIFICATION_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
export const NH107_CENTER_LON_LAT = [79.045, 30.585];

function parseIsoMs(val) {
  if (val === null || val === undefined || typeof val === 'boolean') return null;
  if (typeof val === 'string' && val.trim() === '') return null;
  const ms = Date.parse(String(val));
  return Number.isFinite(ms) ? ms : null;
}

function toFiniteNumber(val) {
  if (val === null || val === undefined || typeof val === 'boolean') return null;
  if (typeof val === 'string' && val.trim() === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function cleanSha256(val) {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Resolves a single NH107 segment's access status strictly from verified metadata.
 * Completely ignores weather, terrain, and bridge tags.
 */
export function resolveNh107SegmentStatus(props = {}, nowMs = Date.now()) {
  const raw = String(props?.status || '').trim().toUpperCase();
  const recognized = NH107_ALLOWED_STATUSES.includes(raw) ? raw : 'UNKNOWN';

  // Preview-only or demo segments are ALWAYS UNKNOWN — never show verified access.
  if (props?.preview_only === true || props?.is_demo === true) {
    return { status: 'UNKNOWN', color: NH107_STATUS_COLORS.UNKNOWN, verified: false, reason: 'preview_only' };
  }

  if (recognized === 'UNKNOWN') {
    return { status: 'UNKNOWN', color: NH107_STATUS_COLORS.UNKNOWN, verified: false, reason: 'unverified' };
  }

  const hasSource = typeof props?.verified_source === 'string' && props.verified_source.trim().length > 0;
  const verifiedMs = parseIsoMs(props?.verified_at);
  if (!hasSource || verifiedMs === null || verifiedMs > nowMs) {
    return { status: 'UNKNOWN', color: NH107_STATUS_COLORS.UNKNOWN, verified: false, reason: 'missing_or_invalid_verification' };
  }

  const explicitExpMs = parseIsoMs(props?.expires_at);
  if (props?.expires_at !== null && props?.expires_at !== undefined && props?.expires_at !== '' && explicitExpMs === null) {
    return { status: 'UNKNOWN', color: NH107_STATUS_COLORS.UNKNOWN, verified: false, reason: 'invalid_expiry' };
  }
  const expiryMs = explicitExpMs !== null ? explicitExpMs : verifiedMs + NH107_DEFAULT_VERIFICATION_TTL_MS;
  if (nowMs >= expiryMs) {
    return { status: 'UNKNOWN', color: NH107_STATUS_COLORS.UNKNOWN, verified: false, reason: 'expired' };
  }

  return {
    status: recognized,
    color: NH107_STATUS_COLORS[recognized] || NH107_STATUS_COLORS.UNKNOWN,
    verified: true,
    reason: 'verified',
  };
}

/**
 * Conservative leg rollup: NEVER returns OPEN unless every single segment is OPEN.
 */
export function summarizeNh107LegStatus(features = []) {
  if (!Array.isArray(features) || features.length === 0) return 'UNKNOWN';
  const statuses = features.map((f) => String(f?.properties?.effective_status || 'UNKNOWN').toUpperCase());
  if (statuses.includes('CLOSED')) return 'CLOSED';
  if (statuses.includes('UNKNOWN')) return 'UNKNOWN';
  if (statuses.includes('CAUTION')) return 'CAUTION';
  if (statuses.every((s) => s === 'OPEN')) return 'OPEN';
  return 'UNKNOWN';
}

/**
 * Evaluates snapshot context validity & expiry (client-side check against end_ist).
 */
export function resolveNh107Context(context = null, nowMs = Date.now()) {
  if (!context || typeof context !== 'object') {
    return { status: 'missing', forecastWindow: 'unavailable', isExpired: false, isInvalid: false, startIst: null, endIst: null, requestedUtc: null, source: null };
  }
  const rawStatus = String(context.status || '').toLowerCase();
  if (rawStatus === 'missing') {
    return { status: 'missing', forecastWindow: 'unavailable', isExpired: false, isInvalid: false, startIst: null, endIst: null, requestedUtc: null, source: null };
  }
  if (rawStatus === 'invalid') {
    return { status: 'invalid', forecastWindow: 'unavailable', isExpired: false, isInvalid: true, startIst: null, endIst: null, requestedUtc: null, source: null };
  }
  if (rawStatus !== 'loaded') {
    return { status: 'invalid', forecastWindow: 'unavailable', isExpired: false, isInvalid: true, startIst: null, endIst: null, requestedUtc: null, source: null };
  }

  const endMs = parseIsoMs(context.end_ist);
  const startMs = parseIsoMs(context.start_ist);
  if (endMs === null || startMs === null || endMs <= startMs) {
    return { status: 'invalid', forecastWindow: 'unavailable', isExpired: false, isInvalid: true, startIst: context.start_ist || null, endIst: context.end_ist || null, requestedUtc: context.requested_utc || null, source: context.source || null };
  }

  const apiWindow = String(context.forecast_window || '').toLowerCase();
  const isExpired = apiWindow === 'expired' || nowMs >= endMs;
  const forecastWindow = isExpired ? 'expired' : nowMs < startMs ? 'upcoming' : 'in_window';

  return {
    status: 'loaded',
    forecastWindow,
    isExpired,
    isInvalid: false,
    startIst: context.start_ist,
    endIst: context.end_ist,
    requestedUtc: context.requested_utc || null,
    source: context.source || 'Open-Meteo and Copernicus GLO-90',
  };
}

/**
 * Validates and normalizes weather snapshot metadata while preserving 0 mm / 0 cm.
 * Never returns numeric weather values as current when context or weather is expired.
 */
export function normalizeWeatherSnapshot(weather, resolvedContext) {
  if (!resolvedContext || resolvedContext.status !== 'loaded') {
    return { status: resolvedContext?.status === 'invalid' ? 'invalid' : 'unavailable' };
  }
  const rawStatus = String(weather?.status || '').toLowerCase();
  if (resolvedContext.isExpired || rawStatus === 'expired') {
    return {
      status: 'expired',
      startIst: resolvedContext.startIst,
      endIst: resolvedContext.endIst,
      requestedUtc: resolvedContext.requestedUtc,
    };
  }
  if (rawStatus !== 'available') {
    return { status: 'unavailable' };
  }
  return {
    status: 'available',
    precipitationMm: toFiniteNumber(weather.precipitation_mm),
    snowfallCm: toFiniteNumber(weather.snowfall_cm),
    peakWindKmh: toFiniteNumber(weather.peak_sampled_wind_kmh),
    peakGustKmh: toFiniteNumber(weather.peak_gust_kmh),
    gridKm: toFiniteNumber(weather.grid_km),
    gridLat: toFiniteNumber(weather.grid_lat),
    gridLon: toFiniteNumber(weather.grid_lon),
  };
}

export function normalizeTerrain(terrain) {
  if (String(terrain?.status || '').toLowerCase() !== 'available') {
    return { status: 'unavailable' };
  }
  return {
    status: 'available',
    elevationM: toFiniteNumber(terrain.elevation_m),
    slopeDeg: toFiniteNumber(terrain.slope_deg),
    localReliefM: toFiniteNumber(terrain.local_relief_m),
  };
}

function isValidLonLatPair(pair) {
  if (!Array.isArray(pair) || pair.length < 2) return false;
  const lon = toFiniteNumber(pair[0]);
  const lat = toFiniteNumber(pair[1]);
  return lon !== null && lat !== null && lon >= -180 && lon <= 180 && lat >= -90 && lat <= 90;
}

/**
 * Validates and normalizes a single NH107 GeoJSON Feature.
 * Returns null if id or [lon, lat] LineString geometry is invalid.
 */
export function normalizeCorridorFeature(feature, resolvedContext, nowMs = Date.now()) {
  if (!feature || feature.type !== 'Feature') return null;
  const id = typeof feature.id === 'string' ? feature.id.trim() : '';
  if (!id) return null;
  const geom = feature.geometry;
  if (!geom || geom.type !== 'LineString' || !Array.isArray(geom.coordinates) || geom.coordinates.length < 2) {
    return null;
  }
  if (!geom.coordinates.every(isValidLonLatPair)) return null;

  const p = feature.properties || {};
  const statusInfo = resolveNh107SegmentStatus(p, nowMs);
  const bridgeTag = p.bridge_tag === 'yes' || p.bridge_tag === 'no' ? p.bridge_tag : null;

  return {
    type: 'Feature',
    id,
    geometry: {
      type: 'LineString',
      coordinates: geom.coordinates.map(([lon, lat]) => [Number(lon), Number(lat)]),
    },
    properties: {
      segment_id: id,
      leg: typeof p.leg === 'string' && p.leg.trim() ? p.leg.trim() : 'NH107',
      length_m: toFiniteNumber(p.length_m),
      bridge_tag: bridgeTag,
      raw_status: String(p.status || 'UNKNOWN').toUpperCase(),
      effective_status: statusInfo.status,
      status_color: statusInfo.color,
      status_verified: statusInfo.verified,
      status_reason: statusInfo.reason,
      reason: typeof p.reason === 'string' ? p.reason : null,
      verified_at: p.verified_at || null,
      expires_at: p.expires_at || null,
      verified_source: p.verified_source || null,
      dataset_sha256: cleanSha256(p.dataset_sha256),
      preview_only: p.preview_only !== false,
      dispatch_allowed: false,
      weather: normalizeWeatherSnapshot(p.weather, resolvedContext),
      terrain: normalizeTerrain(p.terrain),
      midpoint_lon_lat: isValidLonLatPair(p.midpoint_lon_lat)
        ? [Number(p.midpoint_lon_lat[0]), Number(p.midpoint_lon_lat[1])]
        : null,
    },
  };
}

/**
 * Validates and normalizes the /api/ml/corridor/segments FeatureCollection.
 */
export function normalizeCorridorCollection(doc, nowMs = Date.now()) {
  if (!doc || doc.type !== 'FeatureCollection' || !Array.isArray(doc.features)) {
    return { ok: false, error: 'invalid_payload', errorDetail: 'Corridor response is not a valid GeoJSON FeatureCollection.' };
  }
  const context = resolveNh107Context(doc.context, nowMs);
  const seen = new Set();
  const features = [];
  for (const raw of doc.features) {
    const norm = normalizeCorridorFeature(raw, context, nowMs);
    if (!norm || seen.has(norm.id)) continue;
    seen.add(norm.id);
    features.push(norm);
  }
  if (features.length === 0) {
    return { ok: false, error: 'geometry_unavailable', errorDetail: 'No valid NH107 segment geometry found.' };
  }

  const byLeg = {};
  for (const f of features) {
    const leg = f.properties.leg;
    if (!byLeg[leg]) byLeg[leg] = [];
    byLeg[leg].push(f);
  }
  const legSummaries = Object.entries(byLeg).map(([leg, segs]) => ({
    leg,
    count: segs.length,
    bridgeCount: segs.filter((s) => s.properties.bridge_tag === 'yes').length,
    status: summarizeNh107LegStatus(segs),
  }));

  return {
    ok: true,
    corridor: doc.corridor || 'NH107',
    previewOnly: doc.preview_only !== false,
    dispatchAllowed: false,
    datasetSha256: cleanSha256(doc.dataset_sha256) || features.find((f) => f.properties.dataset_sha256)?.properties.dataset_sha256 || null,
    osmBaseTime: doc.osm_base_time || null,
    attribution: doc.attribution || '© OpenStreetMap contributors https://www.openstreetmap.org/copyright',
    note: doc.note || 'Map review only. Weather and terrain do not confirm access.',
    context,
    segmentCount: features.length,
    unknownCount: features.filter((f) => f.properties.effective_status === 'UNKNOWN').length,
    bridgeCount: features.filter((f) => f.properties.bridge_tag === 'yes').length,
    legSummaries,
    type: 'FeatureCollection',
    features,
  };
}

function mapHttpError(status) {
  if (status === 503) return 'geometry_unavailable';
  if (status === 404) return 'not_found';
  return 'server_error';
}

export async function fetchNh107Summary({ signal, basePath = CORRIDOR_BASE_PATH, nowMs = Date.now() } = {}) {
  try {
    const res = await fetch(basePath, { signal, credentials: 'omit' });
    if (!res.ok) return { ok: false, status: res.status, error: mapHttpError(res.status) };
    const doc = await res.json();
    if (!doc || typeof doc !== 'object') return { ok: false, error: 'invalid_payload' };
    return {
      ok: true,
      corridor: doc.corridor || 'NH107',
      segmentCount: toFiniteNumber(doc.segment_count) ?? 0,
      unknownCount: toFiniteNumber(doc.unknown_count) ?? 0,
      weatherAvailable: toFiniteNumber(doc.weather_available) ?? 0,
      terrainAvailable: toFiniteNumber(doc.terrain_available) ?? 0,
      previewOnly: doc.preview_only !== false,
      dispatchAllowed: false,
      datasetSha256: cleanSha256(doc.dataset_sha256),
      osmBaseTime: doc.osm_base_time || null,
      context: resolveNh107Context(doc.context, nowMs),
    };
  } catch (err) {
    if (signal?.aborted || err?.name === 'AbortError') throw err;
    return { ok: false, error: 'network_error' };
  }
}

export async function fetchNh107Segments({ signal, basePath = CORRIDOR_BASE_PATH, nowMs = Date.now() } = {}) {
  try {
    const res = await fetch(`${basePath}/segments`, { signal, credentials: 'omit' });
    if (!res.ok) return { ok: false, status: res.status, error: mapHttpError(res.status) };
    const doc = await res.json();
    return normalizeCorridorCollection(doc, nowMs);
  } catch (err) {
    if (signal?.aborted || err?.name === 'AbortError') throw err;
    return { ok: false, error: 'network_error' };
  }
}

export async function fetchNh107SegmentById(segmentId, { signal, basePath = CORRIDOR_BASE_PATH, nowMs = Date.now() } = {}) {
  const cleanId = String(segmentId || '').trim();
  if (!cleanId) return { ok: false, error: 'not_found' };
  try {
    const res = await fetch(`${basePath}/segments/${encodeURIComponent(cleanId)}`, { signal, credentials: 'omit' });
    if (!res.ok) return { ok: false, status: res.status, error: mapHttpError(res.status) };
    const doc = await res.json();
    const context = resolveNh107Context(doc?.context, nowMs);
    const feature = normalizeCorridorFeature(doc, context, nowMs);
    if (!feature) return { ok: false, error: 'invalid_payload' };
    return {
      ok: true,
      context,
      datasetSha256: cleanSha256(doc?.dataset_sha256) || feature.properties.dataset_sha256 || null,
      osmBaseTime: doc?.osm_base_time || null,
      attribution: doc?.attribution || null,
      feature,
    };
  } catch (err) {
    if (signal?.aborted || err?.name === 'AbortError') throw err;
    return { ok: false, error: 'network_error' };
  }
}

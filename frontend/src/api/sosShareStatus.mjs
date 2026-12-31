/**
 * Pure, framework-free helpers for truthful SOS delivery state classification
 * and family location sharing expiry / error handling.
 *
 * Safety rule: Never claim an alert or location was sent, dispatched, or
 * delivered to emergency services unless explicitly confirmed by a live
 * authorized bridge.
 */

export const SOS_LIVE_SHARE_EXPIRY_HOURS = 6;

function toFiniteCoord(val) {
  if (val === null || val === undefined || typeof val === 'boolean') return null;
  if (typeof val === 'string' && val.trim() === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

/**
 * Classifies an SOS submission response strictly without trusting free-text
 * backend messages such as "Emergency dispatch alerted."
 */
export function classifySosResult(res, { isDemoMode = true } = {}) {
  if (isDemoMode || res?.demo === true || res?.data_origin === 'demo') {
    return {
      kind: 'demo_only',
      isRealDispatch: false,
      emergencyServiceNotified: false,
      showWarning: true,
      showDemoNotice: true,
      cad112Live: false,
      cad108Live: false,
      sosId: null,
      shareToken: null,
    };
  }

  if (!res || typeof res !== 'object') {
    return {
      kind: 'offline_unconfirmed',
      isRealDispatch: false,
      emergencyServiceNotified: false,
      showWarning: true,
      showDemoNotice: false,
      cad112Live: false,
      cad108Live: false,
      sosId: null,
      shareToken: null,
    };
  }

  const rawStatus = String(res.delivery_status || '').toLowerCase();
  const topStatus = String(res.status || '').toUpperCase();

  if (
    topStatus === 'OFFLINE_FALLBACK' ||
    res.offline === true ||
    rawStatus === 'offline_fallback' ||
    rawStatus === 'unconfirmed'
  ) {
    return {
      kind: 'offline_unconfirmed',
      isRealDispatch: false,
      emergencyServiceNotified: false,
      showWarning: true,
      showDemoNotice: false,
      cad112Live: false,
      cad108Live: false,
      sosId: null,
      shareToken: null,
    };
  }

  if (res.success === false || !res.sos_id) {
    return {
      kind: 'failed',
      isRealDispatch: false,
      emergencyServiceNotified: false,
      showWarning: true,
      showDemoNotice: false,
      cad112Live: false,
      cad108Live: false,
      sosId: null,
      shareToken: null,
    };
  }

  const bridge = res.official_cad_bridge || {};
  const cad112Live = bridge['112_erss'] === 'live_authorized';
  const cad108Live = bridge['108_ambulance'] === 'live_authorized';
  const anyCadLive = cad112Live || cad108Live;
  const isDemoCad = rawStatus.includes('demo') || !anyCadLive;

  if (rawStatus === 'acknowledged' && anyCadLive) {
    return {
      kind: 'cad_acknowledged',
      isRealDispatch: true,
      emergencyServiceNotified: true,
      showWarning: false,
      showDemoNotice: false,
      cad112Live,
      cad108Live,
      sosId: res.sos_id,
      shareToken: res.share_token || null,
    };
  }

  if (isDemoCad) {
    return {
      kind: 'saved_demo_cad',
      isRealDispatch: false,
      emergencyServiceNotified: false,
      showWarning: true,
      showDemoNotice: true,
      cad112Live,
      cad108Live,
      sosId: res.sos_id,
      shareToken: res.share_token || null,
    };
  }

  return {
    kind: 'saved_pending_ack',
    isRealDispatch: false,
    emergencyServiceNotified: false,
    showWarning: true,
    showDemoNotice: false,
    cad112Live,
    cad108Live,
    sosId: res.sos_id,
    shareToken: res.share_token || null,
  };
}

/**
 * Builds an honest plain-text SMS payload for manual sending by the user.
 */
export function buildSosSmsPayload({
  lat,
  lon,
  hazardType = 'emergency',
  sosId = null,
  landmark = '',
  lang = 'en',
} = {}) {
  const nLat = toFiniteCoord(lat);
  const nLon = toFiniteCoord(lon);
  const parts = [lang === 'hi' ? 'SOS मदद चाहिए' : 'SOS HELP NEEDED'];
  if (nLat !== null && nLon !== null) {
    parts.push(`Lat:${nLat.toFixed(5)} Lon:${nLon.toFixed(5)}`);
  }
  const cleanLandmark = String(landmark || '').trim();
  if (cleanLandmark) parts.push(cleanLandmark);
  if (hazardType) parts.push(String(hazardType).replace(/_/g, ' '));
  if (sosId) parts.push(`ID:${sosId}`);
  return parts.join(' | ');
}

export function buildSmsHref(body) {
  const text = String(body || '').trim();
  if (!text) return '';
  return `sms:?body=${encodeURIComponent(text)}`;
}

/**
 * Parses an expiry value (epoch ms or ISO string) into epoch ms, or null.
 */
export function parseShareExpiryMs(expiresAt) {
  if (expiresAt === null || expiresAt === undefined || typeof expiresAt === 'boolean') return null;
  if (typeof expiresAt === 'number') return Number.isFinite(expiresAt) ? expiresAt : null;
  if (typeof expiresAt === 'string' && expiresAt.trim() === '') return null;
  const parsed = Date.parse(expiresAt);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Returns true if the share expiry timestamp is in the past or right now,
 * false if still in the future, and null if missing/unparseable.
 */
export function isShareExpiredAt(expiresAt, nowMs = Date.now()) {
  const expMs = parseShareExpiryMs(expiresAt);
  if (expMs === null) return null;
  return expMs <= nowMs;
}

/**
 * Formats remaining share duration in EN or HI.
 */
export function formatRemainingTime(expiresAt, nowMs = Date.now(), lang = 'en') {
  const expMs = parseShareExpiryMs(expiresAt);
  if (expMs === null) return lang === 'hi' ? 'समय-सीमा अज्ञात' : 'Expiry unknown';
  const diffMs = expMs - nowMs;
  if (diffMs <= 0) return lang === 'hi' ? 'समाप्त' : 'Expired';
  const totalMin = Math.ceil(diffMs / 60000);
  if (totalMin <= 1) return lang === 'hi' ? '1 मिनट से कम शेष' : '<1m left';
  if (totalMin < 60) return lang === 'hi' ? `${totalMin} मिनट शेष` : `${totalMin}m left`;
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (mins === 0) return lang === 'hi' ? `${hours} घंटे शेष` : `${hours}h left`;
  return lang === 'hi' ? `${hours} घंटे ${mins} मिनट शेष` : `${hours}h ${mins}m left`;
}

/**
 * Distinguishes offline network loss, timeouts, and server errors so the UI
 * never blames "offline" for a 500 or timeout.
 */
export function classifyShareError(err, { isOnline } = {}) {
  if (err?.name === 'AbortError' || err?.name === 'TimeoutError') return 'timeout';
  if (isOnline === false) return 'offline';
  const msg = String(err?.message || '').toLowerCase();
  if (err?.name === 'TypeError' || msg.includes('failed to fetch') || msg.includes('network')) {
    return 'offline';
  }
  if (msg.includes('timeout')) return 'timeout';
  return 'server_error';
}

export function buildFamilyShareUrl(origin, shareId) {
  const cleanOrigin = String(origin || '').replace(/\/+$/, '');
  const cleanId = encodeURIComponent(String(shareId || '').trim());
  if (!cleanOrigin || !cleanId) return '';
  return `${cleanOrigin}/#/share/${cleanId}`;
}

/**
 * Pure helpers for honest citizen / field report validation, auth gating,
 * and FormData serialization for POST /reports/field.
 *
 * Safety rules:
 * - Blank or "unknown" water depth stays null (omitted from FormData), never 0 cm.
 * - Explicit numeric 0 is preserved as 0 cm.
 * - officialLogin requires HTTPS in production builds; http://localhost and
 *   http://127.0.0.1 are permitted ONLY in development builds (env.DEV === true).
 * - Never invent a fake report ID when the backend response omits report.id.
 */

const LOCAL_DEV_HTTP_RE = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i;

export function isOfficialLoginEnabled(env = {}) {
  if (env.VITE_VERIFIED_LOGIN !== 'true') return false;
  const base = typeof env.VITE_API_BASE_URL === 'string' ? env.VITE_API_BASE_URL.trim() : '';
  if (!base) return false;
  if (base.toLowerCase().startsWith('https://')) return true;
  if (Boolean(env.DEV) && LOCAL_DEV_HTTP_RE.test(base)) return true;
  return false;
}

export function parseWaterDepthCm(raw) {
  if (raw === null || raw === undefined || typeof raw === 'boolean') return null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim().toLowerCase();
    if (trimmed === '' || trimmed === 'unknown') return null;
    const n = Number(trimmed);
    if (!Number.isFinite(n) || n < 0 || n > 300) return Number.NaN;
    return n;
  }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0 || raw > 300) return Number.NaN;
    return raw;
  }
  return Number.NaN;
}

export function formatWaterDepthDisplay(val, lang = 'en') {
  const unknown = lang === 'hi' ? 'अज्ञात' : 'Unknown';
  if (val === null || val === undefined || typeof val === 'boolean') return unknown;
  if (typeof val === 'string' && val.trim() === '') return unknown;
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return unknown;
  return `${n} cm`;
}

export function extractBackendReportId(res) {
  if (!res || typeof res !== 'object') return null;
  const candidate = res?.report?.id ?? res?.report_id ?? res?.id ?? null;
  if (typeof candidate !== 'string') return null;
  const trimmed = candidate.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function buildFieldReportFormData(payload = {}, { sessionUser = null, photoFile = null, voiceBlob = null } = {}) {
  const lat = Number(payload?.lat);
  const lon = Number(payload?.lon);
  if (
    payload?.lat === null ||
    payload?.lat === undefined ||
    payload?.lon === null ||
    payload?.lon === undefined ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lon)
  ) {
    throw new Error('Report location (lat, lon) is required before submitting.');
  }

  const clientReportId =
    payload.client_report_id || `REP-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

  const identityCallsign =
    payload.reporter_callsign ||
    sessionUser?.callsign ||
    sessionUser?.display_name ||
    sessionUser?.user_id ||
    null;

  const form = new FormData();
  const entries = {
    ...payload,
    lat,
    lon,
    client_report_id: clientReportId,
    ...(identityCallsign ? { reporter_callsign: identityCallsign } : {}),
  };

  Object.entries(entries).forEach(([k, v]) => {
    if (v === undefined || v === null) return;
    if (k === 'water_depth_cm') {
      const parsed = parseWaterDepthCm(v);
      // Omit unknown/blank depth completely so backend stores null instead of 0 cm.
      if (parsed === null || Number.isNaN(parsed)) return;
      form.append(k, String(parsed));
      return;
    }
    if (typeof v === 'string' && v.trim() === '') return;
    form.append(k, String(v));
  });

  if (photoFile) form.append('photo', photoFile);
  if (voiceBlob) form.append('voice_note', voiceBlob, 'voice_note.webm');

  return { form, clientReportId };
}

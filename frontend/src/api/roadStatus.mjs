/**
 * Road Segment Status Helper ("Is my road safe?") for Guptkashi – Sonprayag – Gaurikund.
 *
 * Safety rules:
 * - Allowed statuses: 'open' | 'caution' | 'closed' | 'unknown'.
 * - Single expiry config constant: DEFAULT_SEGMENT_EXPIRY_MS (2 hours).
 * - Missing, invalid, future, or expired timestamps ALWAYS resolve to 'unknown' (never 'open').
 * - Rainfall / weather values are strictly ignored and never used to set a status.
 * - DEMO data is OFF by default, blocked in live mode, and visibly labelled DEMO.
 */

export const DEFAULT_SEGMENT_EXPIRY_MS = 2 * 60 * 60 * 1000; // 2 hours
export const GUPTKASHI_CORRIDOR_ID = 'guptkashi-sonprayag-gaurikund';

export const ALLOWED_ROAD_STATUSES = ['open', 'caution', 'closed', 'unknown'];

export const GUPTKASHI_DEFAULT_SEGMENTS = [
  {
    segment_id: 'UK-GUP-SON',
    from_name: 'Guptkashi',
    to_name: 'Sonprayag',
    from_hi: 'गुप्तकाशी',
    to_hi: 'सोनप्रयाग',
    status: 'unknown',
    source_id: null,
    source_name: null,
    source_type: null,
    updated_at: null,
    expires_at: null,
    note_en: null,
    note_hi: null,
    is_demo: false,
  },
  {
    segment_id: 'UK-SON-GAU',
    from_name: 'Sonprayag',
    to_name: 'Gaurikund',
    from_hi: 'सोनप्रयाग',
    to_hi: 'गौरीकुंड',
    status: 'unknown',
    source_id: null,
    source_name: null,
    source_type: null,
    updated_at: null,
    expires_at: null,
    note_en: null,
    note_hi: null,
    is_demo: false,
  },
];

export const DEMO_STATUS_PRESETS = [
  { id: 'expired_and_caution', labelEn: 'DEMO: Caution + Expired Open', labelHi: 'डेमो: सावधानी + समाप्त खुला' },
  { id: 'caution_and_closed', labelEn: 'DEMO: Caution + Closed', labelHi: 'डेमो: सावधानी + बंद' },
  { id: 'open_and_unknown', labelEn: 'DEMO: Open + Unknown', labelHi: 'डेमो: खुला + अज्ञात' },
];

export function parseTimestampMs(ts) {
  if (ts === null || ts === undefined || typeof ts === 'boolean' || ts === '') return null;
  const raw = String(ts).trim();
  if (!raw) return null;
  // Normalize naive ISO date-times as UTC, matching reportUtils.js behavior.
  const isDateOnly = /^\d{4}-\d{2}-\d{2}$/.test(raw);
  const hasTz = /([zZ]|[+-]\d{2}:?\d{2})$/.test(raw);
  const normalized = !isDateOnly && !hasTz && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(raw) ? `${raw}Z` : raw;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Resolves a single road segment record strictly applying timestamp & expiry safety rules.
 * Ignores any rainfall / weather fields on the record.
 */
export function formatRelativeTime(ts, { lang = 'en', nowMs = Date.now() } = {}) {
  const ms = parseTimestampMs(ts);
  if (ms === null || ms > nowMs) return null;
  const diffSec = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (lang === 'hi') {
    if (diffSec < 60) return `${diffSec} सेकंड पहले`;
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)} मिनट पहले`;
    if (diffSec < 86400) {
      const hours = Math.floor(diffSec / 3600);
      return hours === 1 ? '1 घंटा पहले' : `${hours} घंटे पहले`;
    }
    const days = Math.floor(diffSec / 86400);
    return `${days} दिन पहले`;
  }
  if (diffSec < 60) return `${diffSec}s ago`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

export function formatRoadUpdatedAt(ts, { lang = 'en', nowMs = Date.now() } = {}) {
  const ms = parseTimestampMs(ts);
  if (ms === null) return lang === 'hi' ? 'अमान्य' : 'Unknown';
  const ist = new Date(ms).toLocaleString(lang === 'hi' ? 'hi-IN' : 'en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
  const rel = formatRelativeTime(ts, { lang, nowMs });
  return rel ? `${ist} IST (${rel})` : `${ist} IST`;
}

export function resolveSegmentStatus(
  segment,
  { nowMs = Date.now(), defaultExpiryMs = DEFAULT_SEGMENT_EXPIRY_MS } = {}
) {
  const safeSeg = segment && typeof segment === 'object' ? segment : {};
  const base = {
    segment_id: safeSeg.segment_id || 'UNKNOWN-SEG',
    from_name: safeSeg.from_name || '',
    to_name: safeSeg.to_name || '',
    from_hi: safeSeg.from_hi || safeSeg.from_name || '',
    to_hi: safeSeg.to_hi || safeSeg.to_name || '',
    source_id: safeSeg.source_id || null,
    source_name: safeSeg.source_name || null,
    source_type: safeSeg.source_type || null,
    updated_at: safeSeg.updated_at || null,
    expires_at: safeSeg.expires_at || null,
    note_en: safeSeg.note_en || null,
    note_hi: safeSeg.note_hi || null,
    is_demo: Boolean(safeSeg.is_demo),
  };

  const rawStatus = String(safeSeg.status || 'unknown').trim().toLowerCase();
  const normalizedStatus = ALLOWED_ROAD_STATUSES.includes(rawStatus) ? rawStatus : 'unknown';

  if (normalizedStatus === 'unknown') {
    return {
      ...base,
      rawStatus: normalizedStatus,
      effectiveStatus: 'unknown',
      isExpired: false,
      reason: 'no_status_data',
    };
  }

  const updatedMs = parseTimestampMs(safeSeg.updated_at);
  if (updatedMs === null) {
    return {
      ...base,
      rawStatus: normalizedStatus,
      effectiveStatus: 'unknown',
      isExpired: false,
      reason: 'missing_or_invalid_timestamp',
    };
  }

  // Strictly treat future timestamps as Unknown.
  if (updatedMs > nowMs) {
    return {
      ...base,
      rawStatus: normalizedStatus,
      effectiveStatus: 'unknown',
      isExpired: false,
      reason: 'future_timestamp',
    };
  }

  let expiryMs = updatedMs + defaultExpiryMs;
  if (safeSeg.expires_at !== null && safeSeg.expires_at !== undefined && safeSeg.expires_at !== '') {
    const parsedExp = parseTimestampMs(safeSeg.expires_at);
    if (parsedExp === null) {
      return {
        ...base,
        rawStatus: normalizedStatus,
        effectiveStatus: 'unknown',
        isExpired: false,
        reason: 'invalid_expiry_timestamp',
      };
    }
    expiryMs = parsedExp;
  }

  if (nowMs > expiryMs) {
    return {
      ...base,
      rawStatus: normalizedStatus,
      effectiveStatus: 'unknown',
      isExpired: true,
      reason: 'expired_to_unknown',
    };
  }

  return {
    ...base,
    rawStatus: normalizedStatus,
    effectiveStatus: normalizedStatus,
    isExpired: false,
    reason: 'fresh',
  };
}

/**
 * Computes conservative overall corridor status from resolved segments.
 * Never returns 'open' unless every segment is freshly 'open'.
 */
export function summarizeCorridorStatus(resolvedSegments = []) {
  if (!Array.isArray(resolvedSegments) || resolvedSegments.length === 0) return 'unknown';
  const statuses = resolvedSegments.map((s) => s?.effectiveStatus || 'unknown');
  if (statuses.includes('closed')) return 'closed';
  if (statuses.includes('unknown')) return 'unknown';
  if (statuses.includes('caution')) return 'caution';
  if (statuses.every((s) => s === 'open')) return 'open';
  return 'unknown';
}

/**
 * Returns default Unknown segments (used before backend responds or when offline).
 */
export function getDefaultUnknownSegments() {
  return GUPTKASHI_DEFAULT_SEGMENTS.map((seg) => ({ ...seg }));
}

/**
 * Builds clearly labelled DEMO segments for testing only.
 * Always returns null when disabled or when operatingMode === 'live'.
 */
export function buildDemoCorridorSegments({
  preset = 'expired_and_caution',
  operatingMode = 'hybrid',
  enabled = false,
  nowMs = Date.now(),
} = {}) {
  if (!enabled || operatingMode === 'live') return null;

  const minAgo = (m) => new Date(nowMs - m * 60 * 1000).toISOString();
  const demoSource = 'DEMO — Simulated advisory (not real data)';
  const demoSourceHi = 'DEMO — नकली सलाह (असली डेटा नहीं)';

  if (preset === 'caution_and_closed') {
    return [
      {
        ...GUPTKASHI_DEFAULT_SEGMENTS[0],
        status: 'caution',
        source_id: 'demo_bro',
        source_name: demoSource,
        source_name_hi: demoSourceHi,
        source_type: 'official',
        updated_at: minAgo(25),
        expires_at: null,
        note_en: 'DEMO: Single-lane movement near landslide clearance zone.',
        note_hi: 'डेमो: भूस्खलन सफाई क्षेत्र के पास एक-लेन आवागमन।',
        is_demo: true,
      },
      {
        ...GUPTKASHI_DEFAULT_SEGMENTS[1],
        status: 'closed',
        source_id: 'demo_official',
        source_name: demoSource,
        source_name_hi: demoSourceHi,
        source_type: 'official',
        updated_at: minAgo(15),
        expires_at: null,
        note_en: 'DEMO: Debris blocking carriageway; do not proceed.',
        note_hi: 'डेमो: मलबे के कारण सड़क बंद है; आगे न बढ़ें।',
        is_demo: true,
      },
    ];
  }

  if (preset === 'open_and_unknown') {
    return [
      {
        ...GUPTKASHI_DEFAULT_SEGMENTS[0],
        status: 'open',
        source_id: 'demo_field',
        source_name: demoSource,
        source_name_hi: demoSourceHi,
        source_type: 'field_crew',
        updated_at: minAgo(20),
        expires_at: null,
        note_en: 'DEMO: Reported open by sample patrol.',
        note_hi: 'डेमो: नमूना गश्त द्वारा खुला बताया गया।',
        is_demo: true,
      },
      {
        ...GUPTKASHI_DEFAULT_SEGMENTS[1],
        status: 'unknown',
        source_id: null,
        source_name: null,
        source_name_hi: null,
        source_type: null,
        updated_at: null,
        expires_at: null,
        note_en: 'DEMO: No recent verification available.',
        note_hi: 'डेमो: कोई हालिया सत्यापन उपलब्ध नहीं है।',
        is_demo: true,
      },
    ];
  }

  // Default DEMO preset: shows fresh Caution + expired Open resolving to Unknown
  return [
    {
      ...GUPTKASHI_DEFAULT_SEGMENTS[0],
      status: 'caution',
      source_id: 'demo_bro',
      source_name: demoSource,
      source_name_hi: demoSourceHi,
      source_type: 'official',
      updated_at: minAgo(30),
      expires_at: null,
      note_en: 'DEMO: Watch for falling stones and slow traffic.',
      note_hi: 'डेमो: गिरते पत्थरों से सावधान रहें और धीमी गति से चलें।',
      is_demo: true,
    },
    {
      ...GUPTKASHI_DEFAULT_SEGMENTS[1],
      status: 'open',
      source_id: 'demo_field',
      source_name: demoSource,
      source_name_hi: demoSourceHi,
      source_type: 'field_crew',
      updated_at: new Date(nowMs - (DEFAULT_SEGMENT_EXPIRY_MS + 60 * 60 * 1000)).toISOString(), // 3 h old (expired!)
      expires_at: null,
      note_en: 'DEMO: Previously reported open 3 hours ago — now expired to Unknown.',
      note_hi: 'डेमो: 3 घंटे पहले खुला बताया गया था — अब समय सीमा समाप्त होकर अज्ञात है।',
      is_demo: true,
    },
  ];
}

/**
 * Fetches corridor segment status from M3 API when available.
 * Falls back cleanly to default Unknown segments if the endpoint is unavailable.
 */
export async function fetchCorridorStatus(
  corridorId = GUPTKASHI_CORRIDOR_ID,
  { signal, apiBase = '' } = {}
) {
  const url = `${apiBase}/api/v1/roads/segments?corridor_id=${encodeURIComponent(corridorId)}`;
  try {
    const res = await fetch(url, { signal, credentials: 'omit' });
    if (!res.ok) {
      return { source: 'unavailable', segments: getDefaultUnknownSegments() };
    }
    const data = await res.json();
    if (!Array.isArray(data?.segments) || data.segments.length === 0) {
      return { source: 'unavailable', segments: getDefaultUnknownSegments() };
    }
    // Preserve only schema-approved fields so rainfall/weather can never leak into status logic.
    const sanitized = data.segments.map((s) => ({
      segment_id: s.segment_id,
      from_name: s.from_name,
      to_name: s.to_name,
      from_hi: s.from_hi || s.from_name,
      to_hi: s.to_hi || s.to_name,
      status: s.status,
      source_id: s.source_id || null,
      source_name: s.source_name || null,
      source_type: s.source_type || null,
      updated_at: s.updated_at || null,
      expires_at: s.expires_at || null,
      note_en: s.note_en || null,
      note_hi: s.note_hi || null,
      is_demo: Boolean(s.is_demo),
    }));
    return { source: 'live', segments: sanitized };
  } catch (err) {
    if (signal?.aborted || err?.name === 'AbortError') throw err;
    return { source: 'unavailable', segments: getDefaultUnknownSegments() };
  }
}

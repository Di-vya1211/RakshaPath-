/**
 * Pure helpers for honest hospital bed and shelter capacity resolution.
 *
 * Separate expiry windows:
 * - Hospital beds: 1 hour
 * - Shelter capacity: 6 hours
 *
 * Safety rules:
 * - Missing, invalid, future, or expired timestamps always resolve to Unknown.
 * - Demo / unverified records never display numeric bed/capacity counts as available.
 * - Zero (0) is a valid verified integer count, never treated as Unknown.
 * - Unverified phone numbers are labelled Unverified; never show a direct call button for them.
 */

export const HOSPITAL_BED_MAX_AGE_MS = 1 * 60 * 60 * 1000; // 1 hour
export const SHELTER_CAPACITY_MAX_AGE_MS = 6 * 60 * 60 * 1000; // 6 hours

const OFFICIAL_HELPLINES = new Set(['112', '108', '1078', '1070', '1077']);

function parseValidPastMs(value, nowMs) {
  if (value === null || value === undefined || typeof value === 'boolean') {
    return { status: 'missing', ms: null };
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return { status: 'invalid', ms: null };
    if (value > nowMs) return { status: 'future', ms: null };
    return { status: 'valid', ms: value };
  }
  if (typeof value === 'string' && value.trim() === '') {
    return { status: 'missing', ms: null };
  }
  const parsed = Date.parse(String(value));
  if (!Number.isFinite(parsed)) return { status: 'invalid', ms: null };
  if (parsed > nowMs) return { status: 'future', ms: null };
  return { status: 'valid', ms: parsed };
}

function parseExplicitExpiryMs(value) {
  if (value === null || value === undefined || typeof value === 'boolean') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : null;
}

function toNonNegativeInt(val) {
  if (val === null || val === undefined || typeof val === 'boolean') return null;
  if (typeof val === 'string' && val.trim() === '') return null;
  const n = Number(val);
  if (!Number.isInteger(n) || n < 0) return null;
  return n;
}

/**
 * Formats an age relative to nowMs in English or Hindi.
 */
export function formatUpdatedRelative(tsMs, nowMs = Date.now(), lang = 'en') {
  if (tsMs === null || tsMs === undefined || !Number.isFinite(tsMs)) {
    return lang === 'hi' ? 'अज्ञात' : 'Unknown';
  }
  const diffMs = Math.max(0, nowMs - tsMs);
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return lang === 'hi' ? 'अभी' : 'Just now';
  if (mins < 60) return lang === 'hi' ? `${mins} मि. पहले` : `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return lang === 'hi' ? `${hours} घं. पहले` : `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return lang === 'hi' ? `${days} दिन पहले` : `${days}d ago`;
}

/**
 * Always returns a truthful last-updated label for UI display.
 */
export function formatLastUpdatedDisplay(rawTimestamp, nowMs = Date.now(), lang = 'en') {
  const parsed = parseValidPastMs(rawTimestamp, nowMs);
  if (parsed.status === 'missing') {
    return {
      isValid: false,
      reason: 'missing',
      ms: null,
      label: lang === 'hi' ? 'अज्ञात (समय उपलब्ध नहीं)' : 'Unknown (no timestamp)',
    };
  }
  if (parsed.status === 'invalid') {
    return {
      isValid: false,
      reason: 'invalid',
      ms: null,
      label: lang === 'hi' ? 'अज्ञात (अमान्य समय)' : 'Unknown (invalid timestamp)',
    };
  }
  if (parsed.status === 'future') {
    return {
      isValid: false,
      reason: 'future',
      ms: null,
      label: lang === 'hi' ? 'अज्ञात (भविष्य का समय)' : 'Unknown (future timestamp)',
    };
  }
  const d = new Date(parsed.ms);
  const timeStr = d.toLocaleString(lang === 'hi' ? 'hi-IN' : 'en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
  return {
    isValid: true,
    reason: 'valid',
    ms: parsed.ms,
    label: `${timeStr} (${formatUpdatedRelative(parsed.ms, nowMs, lang)})`,
  };
}

/**
 * Validates facility phone verification status.
 * Official national/district emergency helplines (112, 108, 1078, 1070, 1077)
 * are always treated as verified. Any other number requires explicit
 * phone_verified === true from an official source.
 */
export function resolveFacilityPhone(record = {}) {
  const raw =
    record?.reception_phone ||
    record?.phone ||
    record?.contact ||
    '';
  const cleaned = String(raw).trim();
  if (!cleaned) {
    return { hasNumber: false, number: null, verified: false, showCallButton: false };
  }
  const digitsOnly = cleaned.replace(/[^\d+]/g, '');
  if (OFFICIAL_HELPLINES.has(digitsOnly)) {
    return { hasNumber: true, number: digitsOnly, verified: true, showCallButton: true };
  }
  const isOfficiallyVerified = record?.phone_verified === true;
  return {
    hasNumber: true,
    number: cleaned,
    verified: isOfficiallyVerified,
    showCallButton: isOfficiallyVerified,
  };
}

function resolveFreshness(rawTimestamp, rawExpiresAt, maxAgeMs, nowMs) {
  const updated = parseValidPastMs(rawTimestamp, nowMs);
  if (updated.status !== 'valid') {
    return { fresh: false, reason: updated.status, updatedMs: null };
  }
  const explicitExpMs = parseExplicitExpiryMs(rawExpiresAt);
  if (explicitExpMs !== null && explicitExpMs <= nowMs) {
    return { fresh: false, reason: 'expired', updatedMs: updated.ms };
  }
  if (nowMs - updated.ms > maxAgeMs) {
    return { fresh: false, reason: 'expired', updatedMs: updated.ms };
  }
  return { fresh: true, reason: 'fresh', updatedMs: updated.ms };
}

/**
 * Resolves hospital bed availability strictly using the 1-hour expiry rule.
 */
export function resolveHospitalCapacity(hospital = {}, nowMs = Date.now(), lang = 'en') {
  const unknown = lang === 'hi' ? 'अज्ञात' : 'Unknown';
  const sourceRaw = String(hospital?.bed_availability_source || '').trim();
  const isDemo =
    hospital?.data_origin === 'demo' ||
    sourceRaw === 'demonstration_seed' ||
    hospital?.bed_availability_verified !== true;

  const rawTs =
    hospital?.last_verified_at ??
    hospital?.capacity_updated_at ??
    hospital?.updated_at ??
    hospital?.capacity_as_of ??
    null;

  const lastUpdated = formatLastUpdatedDisplay(rawTs, nowMs, lang);
  const freshness = resolveFreshness(rawTs, hospital?.expires_at, HOSPITAL_BED_MAX_AGE_MS, nowMs);

  const sourceLabel = (() => {
    if (hospital?.source_label) return String(hospital.source_label);
    if (sourceRaw === 'demonstration_seed') {
      return lang === 'hi' ? 'DEMO सीड (लाइव नहीं)' : 'DEMO seed (not live)';
    }
    if (sourceRaw === 'authorized_hmis') {
      return lang === 'hi' ? 'अधिकृत HMIS' : 'Authorized HMIS';
    }
    if (sourceRaw === 'hospital_manual_entry') {
      return lang === 'hi' ? 'सत्यापित अस्पताल डेस्क' : 'Verified hospital desk';
    }
    if (!sourceRaw) {
      return isDemo
        ? lang === 'hi' ? 'DEMO / असत्यापित' : 'DEMO / unverified'
        : lang === 'hi' ? 'स्रोत उपलब्ध नहीं' : 'Source unavailable';
    }
    return sourceRaw;
  })();

  const verifiedAndFresh = !isDemo && freshness.fresh;
  const trauma = verifiedAndFresh ? toNonNegativeInt(hospital?.beds_trauma_avail) : null;
  const icu = verifiedAndFresh ? toNonNegativeInt(hospital?.beds_icu_avail) : null;
  const general = verifiedAndFresh ? toNonNegativeInt(hospital?.beds_general_avail) : null;
  const hasAnyVerifiedCount = trauma !== null || icu !== null || general !== null;

  return {
    isVerifiedLive: verifiedAndFresh && hasAnyVerifiedCount,
    isDemo,
    isExpired: freshness.reason === 'expired',
    freshnessReason: freshness.reason,
    bedsTrauma: trauma !== null ? trauma : unknown,
    bedsIcu: icu !== null ? icu : unknown,
    bedsGeneral: general !== null ? general : unknown,
    ambulanceAvailable: verifiedAndFresh ? (toNonNegativeInt(hospital?.ambulance_available) ?? unknown) : unknown,
    statusLabel: verifiedAndFresh && hasAnyVerifiedCount
      ? (lang === 'hi' ? 'सत्यापित (कॉल करके पुष्टि करें)' : 'Verified (call to confirm)')
      : unknown,
    sourceLabel,
    lastUpdatedLabel: lastUpdated.label,
    phone: resolveFacilityPhone(hospital),
    requiresCallToConfirm: true,
  };
}

/**
 * Resolves shelter capacity strictly using the 6-hour expiry rule.
 */
export function resolveShelterCapacity(shelter = {}, nowMs = Date.now(), lang = 'en') {
  const unknown = lang === 'hi' ? 'अज्ञात' : 'Unknown';
  const rawStatus = String(shelter?.status || '').trim().toLowerCase();
  const sourceRaw = String(shelter?.source || '').trim();
  const isDemo =
    shelter?.data_origin === 'demo' ||
    sourceRaw === 'demonstration_seed' ||
    rawStatus.includes('demo') ||
    shelter?.is_live_verified !== true;

  const rawTs = shelter?.updated_at ?? shelter?.last_verified_at ?? null;
  const lastUpdated = formatLastUpdatedDisplay(rawTs, nowMs, lang);
  const freshness = resolveFreshness(rawTs, shelter?.expires_at, SHELTER_CAPACITY_MAX_AGE_MS, nowMs);

  const sourceLabel = (() => {
    if (shelter?.source_label) return String(shelter.source_label);
    if (sourceRaw === 'demonstration_seed' || isDemo) {
      return lang === 'hi' ? 'DEMO सीड (लाइव नहीं)' : 'DEMO seed (not live)';
    }
    if (sourceRaw === 'district_registry') {
      return lang === 'hi' ? 'जिला नियंत्रण कक्ष रजिस्ट्री' : 'District Control Room registry';
    }
    return sourceRaw || (lang === 'hi' ? 'स्रोत उपलब्ध नहीं' : 'Source unavailable');
  })();

  const verifiedAndFresh = !isDemo && freshness.fresh;
  const avail = verifiedAndFresh
    ? toNonNegativeInt(shelter?.capacity_available ?? shelter?.available_capacity)
    : null;
  const total = verifiedAndFresh ? toNonNegativeInt(shelter?.capacity_total) : null;

  const resolvedStatus = (() => {
    if (!verifiedAndFresh) return unknown;
    if (rawStatus === 'open') return lang === 'hi' ? 'खुला' : 'Open';
    if (rawStatus === 'limited') return lang === 'hi' ? 'सीमित स्थान' : 'Limited';
    if (rawStatus === 'full') return lang === 'hi' ? 'भरा हुआ' : 'Full';
    if (rawStatus === 'closed') return lang === 'hi' ? 'बंद' : 'Closed';
    return unknown;
  })();

  return {
    isVerifiedLive: verifiedAndFresh,
    isDemo,
    isExpired: freshness.reason === 'expired',
    freshnessReason: freshness.reason,
    statusLabel: resolvedStatus,
    capacityAvailable: avail !== null ? avail : unknown,
    capacityTotal: total !== null ? total : unknown,
    sourceLabel,
    lastUpdatedLabel: lastUpdated.label,
    phone: resolveFacilityPhone(shelter),
    requiresCallToConfirm: true,
  };
}

/**
 * Display and coordinate-key helpers for daily point rainfall estimates.
 * Informational only — never use these values for road colours, route ranking, or safety alerts.
 */

function toFiniteCoordValue(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const num = Number(value);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

export function isValidRainPoint(coord) {
  if (!Array.isArray(coord) || coord.length < 2) return false;
  const lon = toFiniteCoordValue(coord[0]);
  const lat = toFiniteCoordValue(coord[1]);
  return lon !== null && lat !== null && Math.abs(lat) <= 89 && Math.abs(lon) <= 179;
}

export function normalizeRainPoint(coord) {
  if (!Array.isArray(coord) || coord.length < 2) return null;
  const lon = toFiniteCoordValue(coord[0]);
  const lat = toFiniteCoordValue(coord[1]);
  if (lon === null || lat === null || Math.abs(lat) > 89 || Math.abs(lon) > 179) return null;
  return [lon, lat];
}

export function rainCoordKey(coord) {
  const pt = normalizeRainPoint(coord);
  if (!pt) return null;
  return `${pt[0].toFixed(5)},${pt[1].toFixed(5)}`;
}

/**
 * Formats a rainfall estimate in millimetres.
 * 0 is a valid value and returns "0 mm". Invalid/null returns null.
 */
export function formatRainEstimate(mm) {
  if (mm === null || mm === undefined || typeof mm === 'boolean' || mm === '') return null;
  const num = Number(mm);
  if (!Number.isFinite(num) || num < 0) return null;
  if (num === 0) return '0 mm';
  const rounded = Number(num.toFixed(2));
  return `${rounded === 0 ? Number(num.toFixed(3)) : rounded} mm`;
}

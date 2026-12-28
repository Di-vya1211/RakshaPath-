/**
 * Centralized API base URL configuration for RakshaPath frontend.
 *
 * Preserves existing default behavior:
 * - Backend API (`VITE_API_BASE_URL`): uses explicit env value when set;
 *   otherwise keeps Railway in production builds (so Vercel deployments do not break)
 *   and http://localhost:8000 in local development.
 * - Rainfall ML (`VITE_RAINFALL_API_BASE_URL`): defaults to '' (uses Vite proxy /api/ml -> 8014).
 * - NH107 Corridor (`VITE_CORRIDOR_API_BASE_URL`): defaults to '' (uses Vite proxy /api/ml/corridor -> 8030).
 */

export const DEFAULT_LOCAL_BACKEND_URL = 'http://localhost:8000';
export const DEFAULT_PROD_BACKEND_URL = 'https://rakshapath-backend-production.up.railway.app';

function normalizeBaseUrl(raw) {
  if (typeof raw !== 'string') return '';
  return raw.trim().replace(/\/+$/, '');
}

/**
 * Pure resolver so unit tests can verify dev, prod, and explicit override behaviors.
 */
export function resolveApiConfig(env = {}) {
  const isProd = Boolean(env.PROD);
  const explicitBackend = normalizeBaseUrl(env.VITE_API_BASE_URL);
  const apiBaseUrl = explicitBackend || (isProd ? DEFAULT_PROD_BACKEND_URL : DEFAULT_LOCAL_BACKEND_URL);

  const rainfallBaseUrl = normalizeBaseUrl(env.VITE_RAINFALL_API_BASE_URL);
  const corridorBaseUrl = normalizeBaseUrl(env.VITE_CORRIDOR_API_BASE_URL);

  return {
    apiBaseUrl,
    rainfallBaseUrl,
    corridorBaseUrl,
    rainfallEndpoint: `${rainfallBaseUrl}/api/ml/rainfall`,
    corridorBasePath: `${corridorBaseUrl}/api/ml/corridor`,
  };
}

const _runtimeEnv = typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env : {};
const _resolved = resolveApiConfig(_runtimeEnv);

export const API_BASE_URL = _resolved.apiBaseUrl;
export const RAINFALL_API_BASE_URL = _resolved.rainfallBaseUrl;
export const CORRIDOR_API_BASE_URL = _resolved.corridorBaseUrl;
export const RAINFALL_ENDPOINT = _resolved.rainfallEndpoint;
export const CORRIDOR_BASE_PATH = _resolved.corridorBasePath;

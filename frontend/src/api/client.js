import { point, connects, endpointsOnly } from './routePoints';
import { isBusinessRole, officialLogin } from './accounts';
/**
 * RakshaPath 3.0 Unified API Client
 * Communicates with FastAPI backend (with Bearer auth & WebSocket sync) and
 * provides transparent Embedded Engine fallback for standalone Vercel Edge demos.
 */
import {
  NETWORK_NODES,
  CITY_PRESETS,
  INITIAL_RESCUE_FLEET,
  INITIAL_INCIDENTS,
  calculateHazardRisk,
} from './embeddedEngine';
import { realtimeClient } from './realtimeClient';
import { haversineKm, computeConsistentEta } from './reportUtils';
import { scoreAndRankAlternatives } from './navigationUtils';
import { getVehicleNavProfile, computeVehicleEtaMin } from './vehicleNavigation';
import { API_BASE_URL } from './config.mjs';

const API_BASE = API_BASE_URL;
const OSRM_BASE = import.meta.env.VITE_OSRM_BASE_URL || 'https://router.project-osrm.org';
const AUTH_STORAGE_KEY = 'rakshapath_verified_v2';
const OFFLINE_REPORTS_KEY = 'rakshapath_offline_field_reports';
const OSRM_ROUTE_CACHE = new Map();

let isBackendAvailable = null;

async function checkBackend() {
  try {
    const res = await fetch(`${API_BASE}/`, { method: 'GET', signal: AbortSignal.timeout(2500) });
    isBackendAvailable = res.ok;
  } catch {
    isBackendAvailable = false;
  }
  return isBackendAvailable;
}

async function account(action, fields = {}) {
  const res = await fetch('/api/account', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...fields, action }), signal: AbortSignal.timeout(action === 'session' ? 18000 : 35000),
  });
  if (!res.ok) throw Object.assign(new Error('Account request failed'), { status: res.status });
  return res.json();
}

function getStoredSession() {
  if (!officialLogin) return null;
  try {
    const raw = localStorage.getItem(AUTH_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveStoredSession(session) {
  try {
    if (session) localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(session));
    else localStorage.removeItem(AUTH_STORAGE_KEY);
  } catch {
    // ignore storage limits
  }
}

function authHeaders(extra = {}) {
  const session = getStoredSession();
  const headers = { ...extra };
  if (session?.access_token) {
    headers.Authorization = `Bearer ${session.access_token}`;
  }
  return headers;
}

async function apiFetch(path, options = {}, timeoutMs = 5000) {
  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: authHeaders(options.headers || {}),
    signal: options.signal || AbortSignal.timeout(timeoutMs),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.detail || `HTTP ${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  isBackendAvailable = true;
  return data;
}

// Local fallback stores for standalone edge mode
const dynamicIncidents = [...INITIAL_INCIDENTS];
const localFieldReports = [];
const localActivityFeed = [];

function buildOsrmRouteCandidate(osrmRoute, vehicle, label) {
  const steps = (osrmRoute.legs?.[0]?.steps || [])
    .filter((st) => st.distance > 0 || st.maneuver?.type === 'arrive')
    .map((st) => {
      const mType = st.maneuver?.type || 'continue';
      const mMod = st.maneuver?.modifier || '';
      const road = st.name || st.ref || 'road';
      const prettyType = mType.replace(/_/g, ' ');
      const labelText =
        mType === 'arrive'
          ? 'Arrive at destination'
          : `${prettyType.charAt(0).toUpperCase() + prettyType.slice(1)}${mMod ? ` ${mMod}` : ''} onto ${road}`;
      const stepKm = Math.round((st.distance / 1000) * 100) / 100;
      return {
        road_name: labelText,
        street_name: st.name || st.ref || '',
        maneuver_type: mType,
        maneuver_modifier: mMod,
        location: Array.isArray(st.maneuver?.location) ? st.maneuver.location : null,
        distance_km: stepKm,
        transit_time_min: vehicle === 'heavy_vehicle'
          ? computeVehicleEtaMin(stepKm, vehicle, 0.85)
          : computeConsistentEta(stepKm, vehicle, 0.85),
        is_passable: true,
      };
    });
  const totalDist = Math.round((osrmRoute.distance / 1000) * 10) / 10;
  return {
    label,
    coordinates: osrmRoute.geometry.coordinates,
    total_distance_km: totalDist,
    estimated_transit_time_min: vehicle === 'heavy_vehicle'
      ? computeVehicleEtaMin(totalDist, vehicle, 0.85)
      : computeConsistentEta(totalDist, vehicle, 0.85),
    average_risk_multiplier: 1.5,
    is_fully_passable: true,
    status_reason: 'Road geometry via OSRM; hazard closures not verified',
    segments: steps,
  };
}

export const api = {
  request: apiFetch,
  getSession: () => getStoredSession(),

  workspace: fields => account('workspace',fields),
  restore: () => officialLogin ? Promise.resolve(getStoredSession()) : account('session'),

  login: async ({ userId, role, password, register, displayName, staffId }) => {
    const payload = { user_id: userId, role, password };
    if (!officialLogin) {
      if (role === 'citizen' || isBusinessRole(role)) {
        return account(register ? 'register' : 'login', { ...payload, staffId, display_name: displayName });
      }
      throw new Error('Staff accounts require organization access.');
    }
    const post = (path, body) => apiFetch(path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    if (register) {
      if (role !== 'citizen') throw new Error('Staff accounts must be issued by your organization.');
      await post('/auth/register', { user_id: userId, password, display_name: displayName });
    }
    const data = await post('/auth/login', payload);
    if (!data.access_token || data.user?.role !== role || data.user.user_id !== userId ||
        data.user.is_demo !== false || !data.user.roles?.includes(role)) {
      throw new Error('Account or assigned role could not be verified.');
    }
    const session = { access_token: data.access_token, user: data.user };
    saveStoredSession(session);
    return session;
  },

  logout: async () => {
    if (!officialLogin) return account('logout');
    if (getStoredSession()?.access_token) apiFetch('/auth/logout', { method: 'POST' }).catch(() => {});
    saveStoredSession(null);
  },

  checkStatus: async (force = false) => {
    const online = await checkBackend(force);
    return {
      online,
      mode: online ? 'ONLINE (FastAPI 3.0 Gateway)' : 'EMBEDDED EDGE FALLBACK (Backend Offline)',
    };
  },

  getOperatingMode: async () => {
    try {
      return await apiFetch('/mode', {}, 1500);
    } catch {
      return {
        success: true,
        mode: 'simulation',
        description: 'Embedded frontend simulation fallback (FastAPI backend unreachable).',
        allows_synthetic: true,
        live_only: false,
      };
    }
  },

  setOperatingMode: async (mode, reason = '', regionId = 'prayagraj', options = {}) => {
    const payload = { mode, reason };
    if (options && typeof options === 'object') {
      if (options.enforce_preflight !== undefined) payload.enforce_preflight = Boolean(options.enforce_preflight);
      if (options.confirm_phrase !== undefined) payload.confirm_phrase = options.confirm_phrase;
    }
    return await apiFetch(`/mode?region_id=${encodeURIComponent(regionId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }, 8000);
  },

  getModeComparison: async () => {
    try {
      return await apiFetch('/mode/comparison');
    } catch {
      return null;
    }
  },

  getOpsStatus: async () => {
    try {
      return await apiFetch('/ops/status', {}, 2500);
    } catch {
      return {
        success: false,
        api_status: 'unreachable',
        version: '3.0.0-edge-fallback',
        operating_mode: { mode: 'simulation', description: 'Backend offline' },
        websocket: { active_connections: 0, online_dispatchers: [] },
        external_adapters: [],
        sensors_summary: { total: 0, online: 0, delayed: 0, offline: 0 },
        background_worker: { running: false },
      };
    }
  },

  getAuditLogs: async (limit = 100) => {
    return await apiFetch(`/audit/logs?limit=${limit}`);
  },

  // ----------------- REGIONS, NODES, HOSPITALS, FLEET -----------------

  getRegions: async () => {
    try {
      const data = await apiFetch('/regions', {}, 1200);
      return Array.isArray(data) ? data : (data.regions || []);
    } catch {
      return CITY_PRESETS.map((c) => ({
        id: c.id,
        name: c.name,
        state: c.state,
        district: c.district,
        center: c.coords,
        defaultOrigin: c.defaultOrigin,
        defaultDest: c.defaultDest,
      }));
    }
  },

  getNodes: async (region = null) => {
    if (!region) return [];
    try {
      const data = await apiFetch(`/nodes?region_id=${encodeURIComponent(region)}`, {}, 1200);
      return Array.isArray(data) ? data : (data.features || data.nodes || []);
    } catch {
      const preset = CITY_PRESETS.find((p) => p.id === region);
      if (!preset) return [];
      return Object.entries(NETWORK_NODES)
        .filter(([_, d]) => d.district === preset.district)
        .map(([id, d]) => ({ id, ...d }));
    }
  },

  getHospitals: async (region = null) => {
    if (!region) return [];
    try {
      const data = await apiFetch(`/hospitals?region_id=${encodeURIComponent(region)}`, {}, 1200);
      const list = Array.isArray(data) ? data : (data.hospitals || []);
      return list.map((h) => ({
        ...h,
        beds_trauma_avail: h.trauma_beds_available ?? h.beds_trauma_avail ?? null,
        beds_icu_avail: h.icu_beds_available ?? h.beds_icu_avail ?? null,
        beds_general_avail: h.general_beds_available ?? h.beds_general_avail ?? null,
      }));
    } catch {
      const preset = CITY_PRESETS.find((p) => p.id === region);
      if (!preset) return [];
      const SEED_CAPACITIES = {
        UP_AGRA_HOSP: { trauma: 24, icu: 28, general: 128 },
        UP_SGPGI_LKO: { trauma: 26, icu: 39, general: 150 },
        UP_KGMU_LKO: { trauma: 36, icu: 44, general: 175 },
      };
      return Object.entries(NETWORK_NODES)
        .filter(([_, d]) => d.category === 'Hospital' && d.district === preset.district)
        .map(([id, d]) => {
          const cap = SEED_CAPACITIES[id] || { trauma: 18, icu: 20, general: 80 };
          return {
            id,
            name: d.name,
            district: d.district,
            state: d.state,
            lat: d.lat,
            lon: d.lon,
            beds_trauma_avail: cap.trauma,
            beds_icu_avail: cap.icu,
            beds_general_avail: cap.general,
            capacity_as_of: '2026-11-29',
            bed_availability_verified: false,
            bed_availability_source: 'demonstration_seed',
            bed_availability_notice: 'Reference capacity (as of 2026-11-29, not live)',
          };
        });
    }
  },

  getShelters: async (regionId = null) => {
    try {
      const q = regionId ? `?region_id=${regionId}` : '';
      const data = await apiFetch(`/shelters${q}`, {}, 1500);
      return data.shelters || [];
    } catch {
      const preset = CITY_PRESETS.find((p) => p.id === regionId) || null;
      if (!preset) return [];
      return Object.entries(NETWORK_NODES)
        .filter(([_, d]) => d.category === 'Relief Shelter' && d.district === preset.district)
        .map(([id, d]) => ({
          id,
          name: d.name,
          district: d.district,
          state: d.state,
          lat: d.lat,
          lon: d.lon,
          capacity_available: 120,
          capacity_total: 200,
          status: 'OPEN (DEMO)',
          contact: '1077',
        }));
    }
  },

  updateShelter: async (shelterId, capacityUsed, status = null) => {
    return await apiFetch(`/shelters/${shelterId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ capacity_used: capacityUsed, status }),
    });
  },

  getFleet: async (region = null) => {
    if (!region) return [];
    try {
      const data = await apiFetch(`/fleet?region_id=${encodeURIComponent(region)}`, {}, 1200);
      return Array.isArray(data) ? data : (data.fleet || []);
    } catch {
      const preset = CITY_PRESETS.find((p) => p.id === region);
      if (!preset) return [];
      return INITIAL_RESCUE_FLEET.filter((u) => u.state === preset.state || u.district === preset.district).map((u) => ({
        ...u,
        unit_id: u.id,
        gps_source: 'station_base',
        live_gps_available: false,
      }));
    }
  },

  // ----------------- INCIDENTS & COLLABORATION -----------------

  getIncidents: async (region = null, disasterType = 'flood', options = {}) => {
    if (!region) return [];
    try {
      const data = await apiFetch(`/incidents?region_id=${encodeURIComponent(region)}&disaster_type=${encodeURIComponent(disasterType)}`, {}, 1500);
      return Array.isArray(data) ? data : (data.incidents || []);
    } catch {
      if (options.liveOnly) return [];
      const preset = CITY_PRESETS.find((p) => p.id === region);
      if (!preset) return [];
      return dynamicIncidents.filter(
        (inc) => !inc.district || String(inc.district).toLowerCase() === String(preset.district).toLowerCase()
      );
    }
  },

  createIncident: async (incidentData) => {
    try {
      const data = await apiFetch('/incidents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lat: incidentData.lat,
          lon: incidentData.lon,
          incident_type: incidentData.incident_type || 'medical_emergency',
          disaster_type: incidentData.disaster_type || 'flood',
          severity: typeof incidentData.severity === 'number' ? incidentData.severity : 4,
          description: incidentData.description || incidentData.title || 'Emergency Incident',
          region_id: incidentData.region_id || 'prayagraj',
        }),
      });
      return data.incident || data;
    } catch {
      const newInc = {
        id: `LOC-${dynamicIncidents.length + 1}`,
        ...incidentData,
        status: 'pending',
      };
      dynamicIncidents.unshift(newInc);
      realtimeClient.publishLocalFallback('incident.created', { incident: newInc });
      return newInc;
    }
  },

  claimIncident: async (incidentId, forceOverride = false) => {
    return await apiFetch(`/incidents/${incidentId}/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl_minutes: 15, force_override: forceOverride }),
    });
  },

  releaseIncident: async (incidentId) => {
    return await apiFetch(`/incidents/${incidentId}/release`, { method: 'POST' });
  },

  updateIncidentPriority: async (incidentId, severity, reason = '') => {
    return await apiFetch(`/incidents/${incidentId}/priority`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ severity, reason }),
    });
  },

  resolveIncident: async (incidentId, resolutionNotes = 'Resolved by command') => {
    return await apiFetch(`/incidents/${incidentId}/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ resolution_notes: resolutionNotes }),
    });
  },

  getCommandCenterState: async (regionId = 'prayagraj') => {
    try {
      return await apiFetch(`/command-center/state?region_id=${regionId}`, {}, 2000);
    } catch {
      return {
        success: false,
        online_dispatchers: [],
        activity_feed: localActivityFeed,
        assignment_history: [],
        pending_reoptimizations: [],
        pending_route_confirmations: [],
      };
    }
  },

  triggerReoptimization: async (regionId = 'prayagraj', reason = 'Manual optimization') => {
    return await apiFetch(`/dispatch/reoptimize?region_id=${regionId}&reason=${encodeURIComponent(reason)}`, {
      method: 'POST',
    });
  },

  decideReoptimizationProposal: async (proposalId, decision, notes = '') => {
    return await apiFetch(`/dispatch/proposals/${proposalId}/decide`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision, notes }),
    });
  },

  // ----------------- GPS TRACKING & FIELD REPORTING -----------------

  sendCrewGPS: async (payload) => {
    try {
      return await apiFetch('/telemetry/gps', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
    } catch (err) {
      if (err.status === 403 || err.status === 404 || err.status === 401) {
        return { success: false, error: err.message, status: err.status };
      }
      realtimeClient.publishLocalFallback('crew.location_updated', payload, payload.region_id);
      return { success: true, fallback: true, telemetry: payload };
    }
  },

  confirmRouteChange: async (payload) => {
    return await apiFetch('/telemetry/route-confirm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  },

  getOfflineFieldReports: () => {
    try {
      const raw = JSON.parse(localStorage.getItem(OFFLINE_REPORTS_KEY) || '[]');
      return Array.isArray(raw) ? raw.filter((x) => x && x.client_report_id) : [];
    } catch {
      return [];
    }
  },

  queueOfflineFieldReport: (reportObj) => {
    const list = api.getOfflineFieldReports();
    const cid = reportObj.client_report_id || `OFF-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    if (list.some((x) => x.client_report_id === cid)) {
      return list.find((x) => x.client_report_id === cid);
    }
    const item = {
      ...reportObj,
      client_report_id: cid,
      sync_status: 'queued',
      sync_error: null,
      queued_at: new Date().toISOString(),
    };
    list.push(item);
    localStorage.setItem(OFFLINE_REPORTS_KEY, JSON.stringify(list));
    return item;
  },

  submitFieldReport: async (reportPayload, photoFile = null, voiceBlob = null) => {
    if (
      reportPayload?.lat == null ||
      reportPayload?.lon == null ||
      !Number.isFinite(Number(reportPayload.lat)) ||
      !Number.isFinite(Number(reportPayload.lon))
    ) {
      throw new Error('Report location (GPS or approximate area) is required before submitting.');
    }
    const clientReportId = reportPayload.client_report_id || `REP-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const form = new FormData();
    Object.entries({ ...reportPayload, client_report_id: clientReportId }).forEach(([k, v]) => {
      if (v !== undefined && v !== null) form.append(k, String(v));
    });
    if (photoFile) form.append('photo', photoFile);
    if (voiceBlob) form.append('voice_note', voiceBlob, 'voice_note.webm');

    try {
      const res = await apiFetch('/reports/field', { method: 'POST', body: form }, 6000);
      // Remove from offline queue if it existed
      const remaining = api.getOfflineFieldReports().filter((x) => x.client_report_id !== clientReportId);
      localStorage.setItem(OFFLINE_REPORTS_KEY, JSON.stringify(remaining));
      return res;
    } catch (err) {
      if (err?.status === 403 && reportPayload.report_type === 'citizen_observation') {
        try {
          const inc = await api.createIncident({
            lat: Number(reportPayload.lat),
            lon: Number(reportPayload.lon),
            incident_type: reportPayload.hazard_type || 'flooded_road',
            disaster_type: reportPayload.hazard_type || 'flood',
            severity: Number(reportPayload.severity || 3),
            description: reportPayload.description || reportPayload.title || 'Citizen hazard observation',
            region_id: reportPayload.region_id || undefined,
          });
          const remaining = api.getOfflineFieldReports().filter((x) => x.client_report_id !== clientReportId);
          localStorage.setItem(OFFLINE_REPORTS_KEY, JSON.stringify(remaining));
          return { success: true, report: { ...reportPayload, id: inc.id || clientReportId, verification_status: 'pending' } };
        } catch {
          // fall through to offline queue if incident endpoint also fails
        }
      }
      if ([400, 401, 403, 422].includes(err?.status)) {
        throw err;
      }
      const queued = api.queueOfflineFieldReport({
        ...reportPayload,
        client_report_id: clientReportId,
        sync_error: err.message || 'Network unavailable',
      });
      if (!localFieldReports.some((x) => x.client_report_id === clientReportId)) {
        localFieldReports.unshift({ ...queued, verification_status: 'pending_offline' });
      }
      return { success: true, queued_offline: true, report: queued };
    }
  },

  removeOfflineFieldReport: (clientReportId) => {
    const remaining = api.getOfflineFieldReports().filter((x) => x.client_report_id !== clientReportId);
    localStorage.setItem(OFFLINE_REPORTS_KEY, JSON.stringify(remaining));
    return remaining;
  },

  retryOfflineFieldReport: async (clientReportId) => {
    const list = api.getOfflineFieldReports();
    const target = list.find((x) => x.client_report_id === clientReportId);
    if (!target) return { synced: false, error: 'Report not found in queue' };
    try {
      const form = new FormData();
      Object.entries(target).forEach(([k, v]) => {
        if (
          v !== undefined &&
          v !== null &&
          !['queued_at', 'sync_status', 'sync_error', 'retry_count', 'last_attempt_at'].includes(k)
        ) {
          form.append(k, String(v));
        }
      });
      await apiFetch('/reports/field', { method: 'POST', body: form }, 5000);
      const remaining = list.filter((x) => x.client_report_id !== clientReportId);
      localStorage.setItem(OFFLINE_REPORTS_KEY, JSON.stringify(remaining));
      return { synced: true, remaining: remaining.length };
    } catch (err) {
      const isPermanent = [400, 401, 403, 422].includes(err?.status);
      const updated = list.map((x) =>
        x.client_report_id === clientReportId
          ? {
              ...x,
              sync_status: isPermanent ? 'rejected' : 'retry_pending',
              retry_count: (x.retry_count || 0) + 1,
              last_attempt_at: new Date().toISOString(),
              sync_error: err.message || 'Retry failed',
            }
          : x
      );
      localStorage.setItem(OFFLINE_REPORTS_KEY, JSON.stringify(updated));
      return { synced: false, error: err.message || 'Retry failed' };
    }
  },

  syncOfflineFieldReports: async (onProgress = null) => {
    const pending = api.getOfflineFieldReports();
    if (!pending.length) return { synced: 0, remaining: 0, items: [] };
    const online = await checkBackend();
    if (!online) {
      return { synced: 0, remaining: pending.length, items: pending, offline: true };
    }
    const remaining = [];
    let synced = 0;
    const seen = new Set();

    for (const item of pending) {
      if (seen.has(item.client_report_id)) continue;
      seen.add(item.client_report_id);
      if (item.sync_status === 'rejected') {
        remaining.push(item);
        continue;
      }
      if (onProgress) onProgress(item.client_report_id, 'syncing');

      try {
        const form = new FormData();
        Object.entries(item).forEach(([k, v]) => {
          if (
            v !== undefined &&
            v !== null &&
            !['queued_at', 'sync_status', 'sync_error', 'retry_count', 'last_attempt_at'].includes(k)
          ) {
            form.append(k, String(v));
          }
        });
        await apiFetch('/reports/field', { method: 'POST', body: form }, 5000);
        synced += 1;
      } catch (err) {
        const isPermanent = [400, 401, 403, 422].includes(err?.status);
        remaining.push({
          ...item,
          sync_status: isPermanent ? 'rejected' : 'retry_pending',
          retry_count: (item.retry_count || 0) + 1,
          last_attempt_at: new Date().toISOString(),
          sync_error: err.message || 'Sync failed',
        });
      }
    }
    localStorage.setItem(OFFLINE_REPORTS_KEY, JSON.stringify(remaining));
    return { synced, remaining: remaining.length, items: remaining };
  },

  getFieldReports: async (regionId = null, status = null, strict = false) => {
    try {
      const params = new URLSearchParams();
      if (regionId) params.set('region_id', regionId);
      if (status) params.set('status', status);
      const data = await apiFetch(`/reports/field?${params.toString()}`,{},strict?20000:5000);
      return data.reports || [];
    } catch (error) {
      if(strict)throw error;
      return localFieldReports;
    }
  },

  verifyFieldReport: async (reportId, status, notes = '') => {
    return await apiFetch(`/reports/field/${reportId}/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status, notes }),
    });
  },

  // ----------------- SENSORS, ALERTS, NATIONAL & SOS -----------------

  getSensors: async (regionId = null) => {
    try {
      const q = regionId ? `?region_id=${regionId}` : '';
      return await apiFetch(`/sensors${q}`);
    } catch {
      return { success: false, sensors: [], external_sources: [] };
    }
  },

  syncExternalSensors: async (regionId = 'prayagraj') => {
    return await apiFetch(`/sensors/sync?region_id=${regionId}`, { method: 'POST' }, 8000);
  },

  ingestSensorObservation: async (sensorId, payload) => {
    return await apiFetch(`/sensors/${sensorId}/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  },

  getPredictiveRouteAlerts: async (regionId = 'prayagraj', vehicle = 'ambulance', hour = 1.0) => {
    try {
      return await apiFetch(`/predictions/route-alerts?region_id=${regionId}&vehicle=${vehicle}&hour=${hour}`);
    } catch {
      return { success: false, data_sufficiency: 'insufficient', alerts: [], reason: 'Backend offline' };
    }
  },

  getCivilianSafetySummary: async (regionId = 'prayagraj', disasterType = 'flood') => {
    try {
      return await apiFetch(`/civilian/safety-summary?region_id=${regionId}&disaster_type=${disasterType}`);
    } catch {
      return null;
    }
  },

  getLiveWeather: async (regionId = 'prayagraj') => {
    try {
      return await apiFetch(`/weather/live?region_id=${regionId}`, {}, 7000);
    } catch {
      return null;
    }
  },

  getNationalDashboard: async () => {
    try {
      return await apiFetch('/national/dashboard', {}, 5000);
    } catch {
      return null;
    }
  },

  getSimulationResults: async () => {
    try {
      return await apiFetch('/simulation/results', {}, 4000);
    } catch {
      return null;
    }
  },

  evaluateHazard: (waterDepth, damage, debris, vehicleType) => {
    return calculateHazardRisk(waterDepth, damage, debris, vehicleType);
  },

  suggestHazard: async (payload) => {
    try {
      return await apiFetch('/api/hazard/suggest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }, 6000);
    } catch {
      return {
        success: false,
        suggested_hazard: 'multi-hazard',
        confidence: 0.25,
        is_multi_hazard: true,
        reason: 'Live hazard suggestion unavailable offline; routing conservatively.',
        sources_used: ['Offline Baseline'],
      };
    }
  },

  computeRoute: async (
    source,
    target,
    vehicle,
    waterDepth,
    damage,
    debris,
    incidents,
    regionId = 'prayagraj',
    disasterType = 'flood',
    options = {}
  ) => {
    const origNode = NETWORK_NODES[source];
    const destNode = NETWORK_NODES[target];
    const customOrigin = options?.originCoords; // [lon, lat]
    const customDest = options?.destCoords; // [lon, lat]
    const start=point(customOrigin ?? [origNode?.lon, origNode?.lat]);
    const end=point(customDest ?? [destNode?.lon, destNode?.lat]);
    if(!start || !end) return endpointsOnly(start,end);
    const [originLon,originLat]=start;
    const [destLon,destLat]=end;

    const navVehicle = getVehicleNavProfile(vehicle || 'ambulance');
    const backendVehicleMap = {
      ndrf_truck: 'rescue_truck',
      flood_boat: 'boat_truck',
    };
    const backendVehicle = backendVehicleMap[vehicle] || navVehicle.backendVehicle || vehicle || 'ambulance';

    const straightLineKm =
      originLat != null && originLon != null && destLat != null && destLon != null
        ? Math.round(haversineKm(originLat, originLon, destLat, destLon) * 10) / 10
        : 0;
    const isCrossCity = Boolean(
      (origNode && destNode && origNode.district !== destNode.district) ||
      straightLineKm > 50
    );

    if (originLat != null && originLon != null && destLat != null && destLon != null) {
      try {
        const res = await apiFetch('/api/route', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            region_id: regionId,
            origin_lat: originLat,
            origin_lon: originLon,
            dest_lat: destLat,
            dest_lon: destLon,
            vehicle_type: backendVehicle,
            travel_mode: options.travelMode || 'auto',
            disaster_type: disasterType === 'auto' || disasterType === 'multi-hazard' || disasterType === 'not_sure' ? 'flood' : disasterType,
            severity: options?.severity || 3,
            water_depth_cm: waterDepth,
            damage_level: damage,
            debris_level: debris,
          }),
        }, 4500);
        if (res?.both_routes_closed) return res;
        if (res?.safe_corridor && res.is_road_verified && connects(res.safe_corridor.coordinates,start,end)) {
          const normalizedSegs = (res.safe_corridor.segments || []).map((s) => {
            const distKm = s.distance_km ?? s.length_km ?? (s.length_m ? Math.round((s.length_m / 1000) * 100) / 100 : 0.2);
            const durMin =
              vehicle === 'walking'
                ? Math.round((Number(distKm) / 4.8) * 60 * 10) / 10
                : (s.transit_time_min ?? s.duration_min ?? s.travel_time_min ?? Math.round((Number(distKm) / 30) * 60 * 10) / 10);
            return {
              ...s,
              distance_km: distKm,
              transit_time_min: durMin,
            };
          });
          const totalWalkMin =
            vehicle === 'walking' && normalizedSegs.length
              ? Math.round(normalizedSegs.reduce((a, b) => a + b.transit_time_min, 0) * 10) / 10
              : res.safe_corridor.estimated_transit_time_min;
          return {
            ...res,
            straight_line_km: straightLineKm,
            is_cross_city: isCrossCity,
            safe_corridor: {
              ...res.safe_corridor,
              estimated_transit_time_min: totalWalkMin,
              segments: normalizedSegs,
            },
            alternatives: res.shortest_naive
              ? [{ label: 'Backup Safe Route', ...res.shortest_naive, segments: res.shortest_naive.segments || [] }]
              : [],
          };
        }
      } catch (err) {
        // Respect backend "both routes closed" safety response instead of falling through to OSRM
        const detail = err?.data?.detail;
        if (err?.status === 400 && detail && typeof detail === 'object' && detail.both_routes_closed) {
          return {
            success: false,
            both_routes_closed: true,
            reason: 'both_routes_closed',
            source: 'fastapi_backend_router',
            message: detail.message || 'All routes are currently closed or impassable for this vehicle.',
            straight_line_km: straightLineKm,
            is_cross_city: isCrossCity,
          };
        }
        // try OSRM real road geometry next
      }

      // 2. OSRM road-snapped routing with vehicle profile fallback + retry + cache
      const osrmCandidates = navVehicle.osrmProfiles || (vehicle === 'walking' ? ['foot'] : ['driving']);
      let osrmProfileUsed = osrmCandidates[0];
      let osrmProfileFallback = false;
      let osrmError = null;
      let osrmData = null;

      for (let pIdx = 0; pIdx < osrmCandidates.length; pIdx++) {
        const candidateProfile = osrmCandidates[pIdx];
        const cacheKey = `${originLat.toFixed(4)},${originLon.toFixed(4)}->${destLat.toFixed(4)},${destLon.toFixed(4)}:${candidateProfile}`;

        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const osrmUrl = `${OSRM_BASE}/route/v1/${candidateProfile}/${originLon},${originLat};${destLon},${destLat}?overview=full&geometries=geojson&steps=true&alternatives=true`;
            const r = await fetch(osrmUrl, { signal: AbortSignal.timeout(10000 + attempt * 3000) });
            if (r.status === 429) {
              osrmError = 'rate_limited';
              await new Promise((res) => setTimeout(res, 400 * (attempt + 1)));
              continue;
            }
            if (!r.ok) {
              osrmError = `http_${r.status}`;
              break;
            }
            const parsed = await r.json();
            if (!connects(parsed?.routes?.[0]?.geometry?.coordinates, start, end)) {
              osrmError = 'empty_routes';
              break;
            }
            osrmData = parsed;
            osrmProfileUsed = candidateProfile;
            osrmProfileFallback = pIdx > 0;
            OSRM_ROUTE_CACHE.set(cacheKey, parsed);
            break;
          } catch (err) {
            osrmError = err?.name === 'TimeoutError' ? 'timeout' : 'network_error';
            if (attempt === 0) await new Promise((res) => setTimeout(res, 300));
          }
        }

        if (!osrmData && OSRM_ROUTE_CACHE.has(cacheKey)) {
          osrmData = OSRM_ROUTE_CACHE.get(cacheKey);
          osrmProfileUsed = candidateProfile;
          osrmProfileFallback = pIdx > 0;
        }
        if (osrmData) break;
      }

      if (osrmData?.routes?.[0]?.geometry?.coordinates?.length > 1) {
        const validOsrmRoutes = osrmData.routes
          .slice(0, 3)
          .filter((r) => connects(r?.geometry?.coordinates, start, end))
          .map((r, idx) =>
            buildOsrmRouteCandidate(r, vehicle, idx === 0 ? 'Primary OSRM Route' : `Alternative Route ${idx}`)
          );
        if (validOsrmRoutes.length > 0) {
          const ranked = scoreAndRankAlternatives(validOsrmRoutes, Array.isArray(incidents) ? incidents : []);
          const primaryCand = ranked[0];
          const altCands = ranked.slice(1);
          const bestAlt = altCands[0] || null;
          const allBlockedByClosures = ranked.every((c) => c.liveBlockingCount > 0);
          return {
            success: true,
            both_routes_closed: allBlockedByClosures,
            source: 'osrm',
            osrm_profile_used: osrmProfileUsed,
            osrm_profile_fallback: osrmProfileFallback,
            vehicle_requested: vehicle,
            data_quality: 'osrm_road_geometry_unverified_hazards',
            is_road_verified: false,
            straight_line_km: straightLineKm,
            is_cross_city: isCrossCity,
            has_distinct_backup: altCands.length > 0,
            banner: allBlockedByClosures
              ? 'All available road options intersect reported road closures. Do not proceed.'
              : navVehicle.isHeavyVehicle
              ? 'OSRM driving route only — NOT verified for heavy vehicle weight, height, or width limits. Flooding and closures are unverified.'
              : osrmProfileFallback
              ? `OSRM ${osrmCandidates[0]} profile unavailable; showing ${osrmProfileUsed} route. Flooding and closures are unverified.`
              : 'Road directions from OSRM. Flooding and closures are unverified.',
            safe_corridor: {
              ...primaryCand,
              is_fully_passable: !allBlockedByClosures && primaryCand.liveBlockingCount === 0,
            },
            shortest_naive: bestAlt
              ? {
                  ...bestAlt,
                  status_reason: bestAlt.hasClosureConflict
                    ? 'OSRM alternative intersects reported closure'
                    : 'OSRM alternative road corridor (hazards unverified)',
                }
              : null,
            alternatives: altCands,
          };
        }
      }

      // Do not substitute unrelated sample nodes when routing services fail.
      return endpointsOnly(start,end,osrmError);
    }
    return endpointsOnly(start,end);
  },

  sendCivilianSOS: async (data) => {
    try {
      return await apiFetch('/civilian/sos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_confirmed: true, ...data }),
      });
    } catch {
      return {
        success: false,
        status: 'OFFLINE_FALLBACK',
        delivery_status: 'unconfirmed',
        message: 'Backend unreachable. Use offline 112 / 108 dialer or SMS fallback below.',
        offline_fallback: {
          dial_112: 'tel:112',
          dial_108: 'tel:108',
          sms_payload: `SOS | Lat:${data.lat?.toFixed(5)} Lon:${data.lon?.toFixed(5)} | ${data.hazard_type}`,
          instructions: [
            'Dial 112 or 108 immediately via cellular voice.',
            'Send your coordinates via SMS to your emergency contacts.',
          ],
        },
      };
    }
  },

  getNearbyPlaces: async (regionId = 'prayagraj', lat = null, lon = null) => {
    try {
      const params = new URLSearchParams({ region_id: regionId });
      if (lat != null) params.set('lat', String(lat));
      if (lon != null) params.set('lon', String(lon));
      return await apiFetch(`/places?${params.toString()}`, {}, 3500);
    } catch {
      return { success: false, offline: true, places: [] };
    }
  },

  getV1Alerts: async (regionId = 'prayagraj', vehicle = 'car') => {
    try {
      return await apiFetch(`/alerts?region_id=${encodeURIComponent(regionId)}&vehicle=${encodeURIComponent(vehicle)}`, {}, 3500);
    } catch {
      return { success: false, offline: true, alerts: [], route_alerts: [], data_sufficiency: 'insufficient' };
    }
  },

  createFamilyShare: async ({ lat, lon, accuracy_m = null, duration_minutes = 60 }) => {
    return await apiFetch('/shares', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lat, lon, accuracy_m, duration_minutes }),
    }, 5000);
  },

  getFamilyShare: async (shareId) => {
    const res = await fetch(`${API_BASE}/shares/${encodeURIComponent(shareId)}`, {
      signal: AbortSignal.timeout(5000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const inferredStatus =
        data.link_status ||
        (res.status === 404 ? 'unavailable' : res.status === 410 ? 'expired' : 'error');
      return {
        success: false,
        status: res.status,
        link_status: inferredStatus,
        coordinates_available: false,
        detail: data.detail || 'Share link unavailable.',
      };
    }
    return data;
  },

  updateFamilyShare: async (shareId, { lat, lon, accuracy_m = null, active = true }) => {
    return await apiFetch(`/shares/${encodeURIComponent(shareId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lat, lon, accuracy_m, active }),
    }, 4000);
  },

  revokeFamilyShare: async (shareId) => {
    return await apiFetch(`/shares/${encodeURIComponent(shareId)}`, {
      method: 'DELETE',
    }, 4000);
  },
};

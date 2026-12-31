import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import Header from './components/Header';
import SplashScreen from './components/SplashScreen';
import AuthPage from './components/AuthPage';
import HomeInputView from './components/HomeInputView';
import RouteOutputView from './components/RouteOutputView';
import RoadStatusView from './components/RoadStatusView';
import MyReportsView from './components/MyReportsView';
import ProfileView from './components/ProfileView';
import MapView from './components/MapView';
import TacticalSidebar from './components/TacticalSidebar';
import RouteMetricsHUD from './components/RouteMetricsHUD';
import TacticalDrawer from './components/TacticalDrawer';
import CivilianSafetyCard from './components/CivilianSafetyCard';
import CivilianSOSModal from './components/CivilianSOSModal';
import GuideModal from './components/GuideModal';
import BusinessView from './components/BusinessView';
import { accounts, officialLogin } from './api/accounts';
import HackathonPitchModal from './components/HackathonPitchModal';
import NationalAlertTicker from './components/NationalAlertTicker';
import MissionReportModal from './components/MissionReportModal';
import CitizenPortalView from './components/CitizenPortalView';
import FamilyShareViewer from './components/FamilyShareViewer';
import FleetTerminalView from './components/FleetTerminalView';
import EngineeringLabView from './components/EngineeringLabView';
import NationalDashboardView from './components/NationalDashboardView';
import OpsStatusView from './components/OpsStatusView';
import GovTransportDashboardView from './components/GovTransportDashboardView';
import CompanyDashboardView from './components/CompanyDashboardView';
import { ShieldAlert, ArrowLeft } from 'lucide-react';
import { api } from './api/client';
import { realtimeClient } from './api/realtimeClient';
import { getDevicePosition, watchDevicePosition, classifyGpsQuality, subscribeGeolocationPermission } from './api/geolocation';
import { CITY_PRESETS, NETWORK_NODES, VEHICLE_PROFILES } from './api/embeddedEngine';
import { deriveUnitVehicleProfile, detectCityPreset, formatDisplayName, selectAlerts } from './api/reportUtils';
import { t } from './api/i18n';
import { classifyShareError, formatRemainingTime } from './api/sosShareStatus.mjs';
import { clearOfflineCheckinQueue } from './api/safetyCheckin.mjs';

const ALL_VIEWS = [
  'splash',
  'login',
  'home',
  'route',
  'road-status',
  'reports',
  'alerts',
  'nearby',
  'citizen',
  'profile',
  'crew',
  'officer',
  'national',
  'ops',
  'simulation',
  'transport',
  'company',
  'business',
];

const OPS_MODULES = [
  {
    id: 'crew',
    label: 'Fleet Terminal',
    desc: 'Vehicle GPS, navigation & crew uploads',
    roles: ['field_crew'],
  },
  {
    id: 'officer',
    label: 'Officer Command',
    desc: 'Incident queue, claims & dynamic dispatch',
    roles: ['dispatcher', 'commander', 'admin'],
  },
  {
    id: 'national',
    label: 'National Basins',
    desc: '8 river basins & monitoring grid',
    roles: ['commander', 'admin'],
  },
  {
    id: 'ops',
    label: 'Ops & Sensors',
    desc: 'Backend health, Live Mode & IoT feeds',
    roles: ['commander', 'admin'],
  },
  {
    id: 'simulation',
    label: 'Simulation Lab',
    desc: 'SimPy benchmarks, physics & BOM',
    roles: ['commander', 'admin'],
  },
  {
    id: 'transport',
    label: 'Gov Transport',
    desc: 'Public bus depots & disruptions',
    roles: ['transport_officer', 'depot_manager', 'district_officer', 'commander', 'gov_admin', 'admin'],
  },
  {
    id: 'company',
    label: 'Company Fleet',
    desc: 'Org-isolated fleet, zones & B2B API',
    roles: ['company_admin', 'fleet_manager', 'safety_officer', 'admin'],
  },
];

function parseHashView() {
  const hash = window.location.hash.replace('#/', '').replace('#', '');
  if (hash.startsWith('share/')) return 'share';
  if (ALL_VIEWS.includes(hash)) return hash;
  return localStorage.getItem('rakshapath_seen_intro') === '1' ? 'home' : 'splash';
}

function getShareTokenFromHash() {
  const hash = window.location.hash.replace('#/', '').replace('#', '');
  if (hash.startsWith('share/')) return hash.slice('share/'.length).trim();
  return null;
}

export default function App() {
  const initialHash = parseHashView();
  const [showSplash, setShowSplash] = useState(
    initialHash === 'splash' && localStorage.getItem('rakshapath_seen_intro') !== '1'
  );
  const [activeView, setActiveView] = useState(initialHash === 'splash' ? 'home' : initialHash);
  const [shareToken, setShareToken] = useState(() => getShareTokenFromHash());
  const [activeTrip, setActiveTrip] = useState({ active: false, startedAt: null, shareId: null });

  // Core Auth & Role State
  const [lang, setLang] = useState(() => localStorage.getItem('rakshapath_lang') || 'en');
  const handleSelectLang = (nextLang) => {
    setLang(nextLang);
    localStorage.setItem('rakshapath_lang', nextLang);
  };
  const [currentUser, setCurrentUser] = useState(() => api.getSession()?.user || null);
  const [currentRole, setCurrentRole] = useState(() =>
    formatDisplayName(api.getSession()?.user?.display_name || 'Citizen', api.getSession()?.user?.role || 'citizen')
  );
  const authVersion = useRef(0);
  const returnToBusiness = useRef(false);
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      const version = ++authVersion.current;
      try {
        const result = await api.restore();
        if (!active || version !== authVersion.current) return;
        setCurrentUser(result?.user || null);
        setCurrentRole(result?.user?.display_name || 'Citizen');
      } catch { /* Network failure leaves guest navigation available. */ }
    };
    refresh();
    window.addEventListener('focus', refresh);
    const timer = setInterval(refresh, 300000);
    return () => { active = false; window.removeEventListener('focus', refresh); clearInterval(timer); };
  }, []);
  const userRole = currentUser?.role || 'citizen';

  const allowedOpsTabs = useMemo(() => {
    return OPS_MODULES.filter((m) => m.roles.includes(userRole));
  }, [userRole]);

  const handleSelectView = useCallback((view) => {
    setActiveView(view);
    window.location.hash = `#/${view}`;
  }, []);

  useEffect(() => {
    const handleHashChange = () => {
      const hash = window.location.hash.replace('#/', '').replace('#', '');
      if (hash === 'splash') {
        setShowSplash(true);
        return;
      }
      if (hash.startsWith('share/')) {
        setShowSplash(false);
        setShareToken(hash.slice('share/'.length).trim());
        setActiveView('share');
        return;
      }
      if (ALL_VIEWS.includes(hash)) {
        setShowSplash(false);
        setActiveView(hash);
      }
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  // Core City & Hazard State (never assume a city before GPS consent or user selection)
  const [currentCityId, setCurrentCityId] = useState(null);
  const [disasterType, setDisasterType] = useState('auto');
  const [isCivilianMode, setIsCivilianMode] = useState(false);
  const [wsStatus, setWsStatus] = useState('disconnected');
  const [operatingMode, setOperatingMode] = useState('hybrid');
  const [realtimeTick, setRealtimeTick] = useState(0);
  const [liveCrewDispatch, setLiveCrewDispatch] = useState(null);

  // Selected Territory & Endpoints (all default to empty/null until GPS or user selection)
  const [selectedState, setSelectedState] = useState('');
  const [selectedDistrict, setSelectedDistrict] = useState('');
  const [originNodeId, setOriginNodeId] = useState(null);
  const [destNodeId, setDestNodeId] = useState(null);
  const [customRouteEndpoints, setCustomRouteEndpoints] = useState(null);

  // Vehicle Profile, Priority & Hazard Physics (role-appropriate default)
  const [vehicleType, setVehicleType] = useState(() => {
    const r = api.getSession()?.user?.role || 'citizen';
    return ['field_crew', 'dispatcher', 'commander', 'admin'].includes(r) ? 'ambulance' : 'car';
  });
  const [priority, setPriority] = useState('normal');
  const [prioritySeverity, setPrioritySeverity] = useState(2);
  const [waterDepth, setWaterDepth] = useState(40);
  const [damageLevel, setDamageLevel] = useState(2.5);
  const [debrisLevel, setDebrisLevel] = useState(1.5);

  // Computed Route & Telemetry
  const [findingRoute, setFindingRoute] = useState(false);
  const [routeData, setRouteData] = useState(null);
  const [hospitals, setHospitals] = useState([]);
  const [fleet, setFleet] = useState([]);
  const [incidents, setIncidents] = useState([]);
  const [mapCenter, setMapCenter] = useState(null);

  // Modals & Telemetry

  const [isSOSOpen, setIsSOSOpen] = useState(false);
  const [isGuideOpen, setIsGuideOpen] = useState(false);
  const [isPitchOpen, setIsPitchOpen] = useState(false);
  const [isReportOpen, setIsReportOpen] = useState(false);
  const [vehicleLivePos, setVehicleLivePos] = useState(null);
  const [userGpsCoords, setUserGpsCoords] = useState(null);
  const [userGpsMeta, setUserGpsMeta] = useState(null);
  const [gpsBanner, setGpsBanner] = useState(null);
  const [selectedIncident, setSelectedIncident] = useState(null);

  useEffect(() => {
    return subscribeGeolocationPermission((permState) => {
      if (permState === 'denied') {
        setUserGpsMeta((prev) => ({
          ...(prev || {}),
          state: 'denied',
          quality: classifyGpsQuality({ state: 'denied' }),
        }));
      }
    });
  }, []);

  const statesList = useMemo(() => {
    return Array.from(new Set(Object.values(NETWORK_NODES).map((n) => n.state)));
  }, []);

  const districtsList = useMemo(() => {
    return Array.from(
      new Set(
        Object.values(NETWORK_NODES)
          .filter((n) => n.state === selectedState)
          .map((n) => n.district)
      )
    );
  }, [selectedState]);

  const currentNodes = useMemo(() => {
    return Object.entries(NETWORK_NODES)
      .filter(([_, n]) => n.state === selectedState && (n.district === selectedDistrict || districtsList.length <= 1))
      .map(([id, n]) => ({ id, ...n }));
  }, [selectedState, selectedDistrict, districtsList]);

  const handleSelectCity = useCallback((cityId) => {
    const preset = CITY_PRESETS.find((c) => c.id === cityId);
    if (!preset) return;
    setCurrentCityId(cityId);
    setSelectedState(preset.state);
    setSelectedDistrict(preset.district);
    setOriginNodeId(null);
    setDestNodeId(null);
    setDisasterType('auto');
    setCustomRouteEndpoints(null);
    setMapCenter(preset.coords);
  }, []);

  useEffect(()=>{
    if(initialHash==='reports')handleSelectCity(new URLSearchParams(window.location.search).get('city'));
  },[handleSelectCity]);

  const handleSelectState = (state) => {
    setSelectedState(state);
    const firstDistrict = Object.values(NETWORK_NODES).find((n) => n.state === state)?.district || '';
    setSelectedDistrict(firstDistrict);
    const stateNodes = Object.entries(NETWORK_NODES).filter(([, n]) => n.state === state);
    setOriginNodeId(null);
    setDestNodeId(null);
    if (stateNodes.length > 0) {
      const hosp = stateNodes.find(([, n]) => n.category === 'Hospital') || stateNodes[0];
      setMapCenter([hosp[1].lon, hosp[1].lat]);
    }
  };

  const handleSelectDistrict = (district) => {
    setSelectedDistrict(district);
    const distNodes = Object.entries(NETWORK_NODES).filter(([, n]) => n.district === district);
    setOriginNodeId(null);
    setDestNodeId(null);
    if (distNodes.length > 0) {
      const hosp = distNodes.find(([, n]) => n.category === 'Hospital') || distNodes[0];
      setMapCenter([hosp[1].lon, hosp[1].lat]);
    }
  };

  const syncRegionFromStart = useCallback(
    ({ lat, lon, district, state, selectedOriginId = null }) => {
      const preset = detectCityPreset({ lat, lon, district, state, cityPresets: CITY_PRESETS });
      if (preset) {
        if (preset.id !== currentCityId) {
          setCurrentCityId(preset.id);
        }
        setSelectedState(preset.state);
        setSelectedDistrict(preset.district);
        const currentDest = destNodeId ? NETWORK_NODES[destNodeId] : null;
        if (currentDest && selectedOriginId && destNodeId === selectedOriginId) {
          setDestNodeId(null);
        }
      } else {
        if (state) setSelectedState(state);
        if (district) setSelectedDistrict(district);
      }
    },
    [currentCityId, destNodeId]
  );

  const handleSelectOriginNode = useCallback(
    (nodeId) => {
      setOriginNodeId(nodeId);
      setCustomRouteEndpoints(null);
      const n = NETWORK_NODES[nodeId];
      if (n) {
        setMapCenter([n.lon, n.lat]);
        syncRegionFromStart({ lat: n.lat, lon: n.lon, district: n.district, state: n.state, selectedOriginId: nodeId });
      }
    },
    [syncRegionFromStart]
  );

  const handleSearchSelect = (nodeId, nodeData) => {
    handleSelectOriginNode(nodeId);
  };

  const handleGeolocate = async () => {
    setGpsBanner({ ok: true, text: 'Acquiring live device GPS location...' });
    try {
      const { pos, mode } = await getDevicePosition();
      const { latitude, longitude, accuracy, heading, speed } = pos.coords;
      const quality = classifyGpsQuality({
        accuracy_m: accuracy,
        timestamp: pos.timestamp || Date.now(),
        mode,
        state: 'locked',
      });
      setUserGpsCoords([longitude, latitude]);
      setUserGpsMeta({
        accuracy_m: accuracy != null ? Math.round(accuracy) : null,
        heading: heading != null && Number.isFinite(heading) ? heading : null,
        speed_mps: speed != null && Number.isFinite(speed) ? speed : null,
        mode,
        state: 'locked',
        updated_at: new Date(pos.timestamp || Date.now()).toISOString(),
        error: null,
        quality,
      });
      setMapCenter([longitude, latitude]);

      let nearest = null;
      let minDist = Infinity;
      Object.entries(NETWORK_NODES).forEach(([id, n]) => {
        const d = Math.hypot(n.lat - latitude, n.lon - longitude);
        if (d < minDist) {
          minDist = d;
          nearest = { id, ...n };
        }
      });
      if (nearest) {
        setOriginNodeId(nearest.id);
        syncRegionFromStart({
          lat: latitude,
          lon: longitude,
          district: nearest.district,
          state: nearest.state,
        });
      } else {
        syncRegionFromStart({ lat: latitude, lon: longitude });
      }
      setGpsBanner({
        ok: !quality.isWeak,
        text: `GPS Locked (${mode === 'network_fallback' ? 'Wi-Fi/Network' : quality.level === 'weak' ? 'Weak Signal' : 'High Accuracy'}): ${latitude.toFixed(5)}, ${longitude.toFixed(5)}${accuracy ? ` (±${Math.round(accuracy)}m)` : ''}${quality.isWeak ? ' — signal is weak, move outdoors for better accuracy.' : ''}`,
      });
      setTimeout(() => setGpsBanner(null), 6500);
      return true;
    } catch (err) {
      const quality = classifyGpsQuality({ state: err.state || 'unavailable' });
      setUserGpsMeta({
        accuracy_m: null,
        heading: null,
        speed_mps: null,
        mode: null,
        state: err.state || 'unavailable',
        updated_at: new Date().toISOString(),
        error: err.message || 'Could not determine your GPS location.',
        recovery: err.recovery || null,
        quality,
      });
      setGpsBanner({
        ok: false,
        text: `${err.message || 'Could not determine your GPS location.'}${err.recovery ? ` ${err.recovery}` : ''}`,
      });
      setTimeout(() => setGpsBanner(null), 9000);
    }
  };

  const handleApplyScenario = (sc) => {
    setCurrentCityId(sc.cityId);
    setSelectedState(sc.state);
    setSelectedDistrict(sc.district);
    setOriginNodeId(sc.origin);
    setDestNodeId(sc.dest);
    setVehicleType(sc.vehicle);
    setWaterDepth(sc.waterDepth);
    setDamageLevel(sc.damage);
    setDebrisLevel(sc.debris);
    setDisasterType(sc.disasterType);
    if (sc.civilian !== undefined) {
      setIsCivilianMode(sc.civilian);
    }
    const n = NETWORK_NODES[sc.origin];
    if (n) {
      setMapCenter([n.lon, n.lat]);
    }
  };

  // Derive assigned unit & lock vehicle profile for Field Crew (Issues 22 & 23)
  const assignedUnit = useMemo(() => {
    if (userRole !== 'field_crew') return null;
    const targetId = currentUser?.unit_id || 'AMB-01';
    return (fleet || []).find((u) => (u.unit_id || u.id) === targetId) || fleet?.[0] || { unit_id: targetId, class_id: 'ambulance' };
  }, [userRole, currentUser?.unit_id, fleet]);

  const effectiveVehicleType = useMemo(() => {
    if (userRole === 'field_crew' && assignedUnit) {
      return deriveUnitVehicleProfile(assignedUnit, 'ambulance').key;
    }
    return vehicleType;
  }, [userRole, assignedUnit, vehicleType]);

  const vehicleEval = useMemo(() => {
    return api.evaluateHazard(waterDepth, damageLevel, debrisLevel, effectiveVehicleType);
  }, [waterDepth, damageLevel, debrisLevel, effectiveVehicleType]);

  const routeRequest = useRef(0);
  const recalculateRoute = useCallback(
    async (overrideOpts = null) => {
      if (!overrideOpts && !customRouteEndpoints) return;
      const requestId = ++routeRequest.current;
      try {
        const opts = overrideOpts || customRouteEndpoints || {};
        if (!originNodeId && !opts.originCoords) return;
        if (!destNodeId && !opts.destCoords) return;
        setFindingRoute(true);
        const haz = opts.effectiveHazard || (disasterType === 'auto' ? 'flood' : disasterType);
        const res = await api.computeRoute(
          originNodeId,
          destNodeId,
          effectiveVehicleType,
          waterDepth,
          damageLevel,
          debrisLevel,
          incidents,
          currentCityId,
          haz,
          { ...opts, severity: prioritySeverity }
        );
        if (requestId === routeRequest.current) setRouteData(res);
      } catch (err) {
        if (requestId === routeRequest.current) setRouteData({source:'endpoints_only', reason:'unavailable'});
      } finally {
        if (requestId === routeRequest.current) setFindingRoute(false);
      }
    },
    [
      originNodeId,
      destNodeId,
      effectiveVehicleType,
      waterDepth,
      damageLevel,
      debrisLevel,
      incidents,
      currentCityId,
      disasterType,
      customRouteEndpoints,
      prioritySeverity,
    ]
  );

  useEffect(() => {
    recalculateRoute();
  }, [recalculateRoute]);

  const loadCityData = useCallback(async () => {
    const [hospData, fleetData, incData, modeRes] = await Promise.all([
      api.getHospitals(currentCityId),
      api.getFleet(currentCityId),
      api.getIncidents(currentCityId, disasterType),
      api.getOperatingMode(),
    ]);
    setHospitals(hospData);
    setFleet(fleetData);
    setIncidents(incData);
    if (modeRes?.mode) setOperatingMode(modeRes.mode);
  }, [currentCityId, disasterType]);

  useEffect(() => {
    loadCityData();
  }, [loadCityData]);

  const loadCityDataRef = useRef(loadCityData);
  const recalculateRouteRef = useRef(recalculateRoute);
  useEffect(() => {
    loadCityDataRef.current = loadCityData;
    recalculateRouteRef.current = recalculateRoute;
  }, [loadCityData, recalculateRoute]);

  // Real-time WebSocket Connection & Event Listeners
  useEffect(() => {
    if (!currentCityId) return undefined;
    const sess = api.getSession();
    realtimeClient.connect({ token: sess?.access_token || null, regionId: currentCityId });

    const unsubStatus = realtimeClient.subscribeStatus((st) => {
      setWsStatus(st.status);
    });

    const unsubEvents = realtimeClient.subscribe((evt) => {
      const { event_type, payload } = evt;
      setRealtimeTick((t) => t + 1);

      if (event_type === 'mode.changed' && payload?.mode) {
        setOperatingMode(payload.mode);
        loadCityDataRef.current();
      } else if (event_type === 'incident.created' && payload?.incident) {
        setIncidents((prev) => {
          if (prev.some((i) => i.id === payload.incident.id)) return prev;
          return [payload.incident, ...prev];
        });
      } else if (
        ['incident.claimed', 'incident.released', 'incident.priority_updated', 'incident.resolved'].includes(event_type) &&
        payload?.incident
      ) {
        setIncidents((prev) => prev.map((i) => (i.id === payload.incident.id ? payload.incident : i)));
      } else if (event_type === 'crew.location_updated' && payload?.unit_id) {
        setFleet((prev) =>
          prev.map((u) =>
            (u.unit_id || u.id) === payload.unit_id
              ? {
                  ...u,
                  lat: payload.lat,
                  lon: payload.lon,
                  crew_status: payload.crew_status,
                  current_eta_minutes: payload.current_eta_minutes,
                  live_gps_available: true,
                }
              : u
          )
        );
      } else if (event_type === 'dispatch.assigned' && payload?.recommendation) {
        setLiveCrewDispatch(payload.recommendation);
        if (userRole === 'field_crew' && payload.recommendation.primary_route?.coordinates?.length > 1) {
          setRouteData((prev) => ({
            ...(prev || {}),
            source: 'websocket_dispatch_update',
            safe_corridor: {
              ...(prev?.safe_corridor || {}),
              coordinates: payload.recommendation.primary_route.coordinates,
              total_distance_km: payload.recommendation.primary_route.distance_km ?? prev?.safe_corridor?.total_distance_km,
              estimated_transit_time_min: payload.recommendation.primary_route.eta_minutes ?? prev?.safe_corridor?.estimated_transit_time_min,
            },
          }));
        }
        loadCityDataRef.current();
      } else if (['report.verified', 'road.closed', 'dispatch.reoptimized'].includes(event_type)) {
        recalculateRouteRef.current();
        loadCityDataRef.current();
      }
    });

    return () => {
      unsubStatus();
      unsubEvents();
      realtimeClient.disconnect();
    };
  }, [currentCityId, currentUser?.user_id]);

  const handleReportIncident = async (newIncidentData) => {
    const created = await api.createIncident(newIncidentData);
    setIncidents((prev) => [created, ...prev]);
    recalculateRoute();
  };

  const handleLogout = async () => {
    if (activeTrip.shareId) {
      const stopped = await handleEndTrip();
      if (!stopped.ok) window.alert('Location updates paused. The existing link may still show the last location until expiry.');
    }
    setActiveTrip({ active: false, shareId: null, startedAt: null });
    returnToBusiness.current = false;
    ++authVersion.current;
    try { await api.logout(); } catch {
      window.alert('Could not confirm logout. Check your connection and try again.');
      return;
    }
    ++authVersion.current;
    setCurrentUser(null);
    setCurrentRole('Citizen');
    setVehicleType('car');
    setOriginNodeId(null);
    setUserGpsCoords(null);
    setDestNodeId(null);
    setCustomRouteEndpoints(null);
    setRouteData(null);
    clearOfflineCheckinQueue();
    handleSelectView('login');
  };

  const originCoords = useMemo(() => {
    if (customRouteEndpoints?.originCoords) return customRouteEndpoints.originCoords;
    const n = NETWORK_NODES[originNodeId];
    return n ? [n.lon, n.lat] : null;
  }, [originNodeId, customRouteEndpoints]);

  const destCoords = useMemo(() => {
    if (customRouteEndpoints?.destCoords) return customRouteEndpoints.destCoords;
    const n = NETWORK_NODES[destNodeId];
    return n ? [n.lon, n.lat] : null;
  }, [destNodeId, customRouteEndpoints]);

  const originName =
    customRouteEndpoints?.usingLiveGps && customRouteEndpoints?.originCoords
      ? 'My Live GPS'
      : customRouteEndpoints?.originLabel || NETWORK_NODES[originNodeId]?.name || 'Origin';
  const destName = customRouteEndpoints?.destLabel || NETWORK_NODES[destNodeId]?.name || 'Destination';

  // Enforce RBAC for operational views in UI (backend continues strict server-side enforcement)
  const opsRule = OPS_MODULES.find((m) => m.id === activeView);
  const isOpsRestricted = opsRule && !opsRule.roles.includes(userRole);

  const [shareWarning, setShareWarning] = useState('');
  const [shareLastSentAt, setShareLastSentAt] = useState(null);
  const [shareExpiredNotice, setShareExpiredNotice] = useState(false);
  const [shareClockMs, setShareClockMs] = useState(() => Date.now());

  // Sharing follows explicit consent, independently of the current screen.
  useEffect(() => {
    const { shareId, expires, revokeError } = activeTrip;
    if (!shareId || revokeError || !expires) return;
    const tick = setInterval(() => setShareClockMs(Date.now()), 30000);
    const timeout = setTimeout(() => {
      setShareExpiredNotice(true);
      setShareWarning('');
      setShareLastSentAt(null);
      setActiveTrip((prev) =>
        prev.shareId === shareId ? { ...prev, shareId: null, expires: null, revokeError: null } : prev
      );
    }, Math.max(0, expires - Date.now()));
    let busy = false;
    const stop = watchDevicePosition(async ({ coords, timestamp }) => {
      if (busy || Date.now() >= expires || Date.now() - timestamp > 30000) return;
      busy = true;
      try {
        const res = await api.updateFamilyShare(shareId, {
          lat: coords.latitude, lon: coords.longitude, accuracy_m: coords.accuracy, active: true
        });
        if (res?.success === false) {
          setShareWarning(t(lang, 'share_update_failed'));
        } else {
          setShareLastSentAt(Date.now());
          setShareWarning('');
        }
      } catch (err) {
        const kind = classifyShareError(err, { isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true });
        setShareWarning(kind === 'timeout' ? t(lang, 'share_update_timeout') : t(lang, 'share_update_failed'));
      } finally { busy = false; }
    }, () => setShareWarning(t(lang, 'share_paused_gps')));
    return () => { clearTimeout(timeout); clearInterval(tick); stop(); };
  }, [activeTrip.shareId, activeTrip.expires, activeTrip.revokeError, lang]);
  const handleEndTrip = useCallback(async (shareOnly = false) => {
    if (activeTrip?.shareId) {
      try {
        const res = await api.revokeFamilyShare(activeTrip.shareId);
        if (!res?.revoked && !res?.success) {
          const msg = t(lang, 'share_stop_failed');
          setActiveTrip((prev) => ({ ...prev, active: false, revokeError: msg }));
          return { ok: false, error: msg };
        }
      } catch {
        const msg = t(lang, 'share_stop_failed');
        setActiveTrip((prev) => ({ ...prev, active: false, revokeError: msg }));
        return { ok: false, error: msg };
      }
    }
    setShareWarning('');
    setShareLastSentAt(null);
    setShareExpiredNotice(false);
    setActiveTrip(prev => ({
      active: shareOnly && prev.active, startedAt: shareOnly ? prev.startedAt : null,
      shareId: null, expires: null, revokeError: null
    }));
    return { ok: true };
  }, [activeTrip?.shareId, lang]);

  // 1. Splash Screen (~3 seconds -> Guest Home Map)
  if (showSplash) {
    return (
      <SplashScreen
        onFinish={() => {
          localStorage.setItem('rakshapath_seen_intro', '1');
          setShowSplash(false);
          handleSelectView('home');
        }}
      />
    );
  }

  // Family Trip Share Public Viewer (#/share/:token)
  if (activeView === 'share' && shareToken) {
    return (
      <FamilyShareViewer
        token={shareToken}
        lang={lang}
        onBackHome={(sharedCoords) => {
          if (Array.isArray(sharedCoords) && sharedCoords.length >= 2) {
            setMapCenter(sharedCoords);
          }
          handleSelectView('home');
        }}
      />
    );
  }

  if (activeView === 'business' && !officialLogin) {
    return <BusinessView key={currentUser?.user_id || 'guest'}
      onLogin={() => {returnToBusiness.current = true; handleSelectView('login');}}
      onHome={() => {returnToBusiness.current = false; handleSelectView('home');}} onLogout={handleLogout}/>;
  }

  // 2. Explicit Staff / User Login Page (Guest map & 112 SOS work without login)
  if (activeView === 'login') {
    return (
      <>
        <AuthPage
          onAuthComplete={(session,business) => {
            if (currentUser?.user_id !== session.user?.user_id) {
              clearOfflineCheckinQueue();
            }
            if (activeTrip.shareId && currentUser?.user_id !== session.user?.user_id) {
              handleEndTrip().then(result => {
                if (!result.ok) window.alert('Location sharing paused. The previous link may still show the last location until expiry.');
              });
            }
            ++authVersion.current;
            setCurrentUser(session.user || null);
            setCurrentRole(session.user?.display_name || 'Citizen');
            const r = session.user?.role || 'citizen';
            setVehicleType(['field_crew', 'dispatcher', 'commander', 'admin'].includes(r) ? 'ambulance' : 'car');
            const next = business || returnToBusiness.current ? 'business' : accounts.find(account => account.id === r)?.view || 'home';
            returnToBusiness.current = false;
            handleSelectView(next);
          }}
          onReplaySplash={() => setShowSplash(true)}
          onOpenSOS={() => setIsSOSOpen(true)}
        />
        <CivilianSOSModal currentUser={currentUser} key={currentUser?.user_id || "guest"}
          isOpen={isSOSOpen}
          onClose={() => setIsSOSOpen(false)}
          regionId={currentCityId}
          disasterType={disasterType}
          userGpsCoords={userGpsCoords}
          regionCenter={mapCenter}
          operatingMode={operatingMode}
          lang={lang}
          onReportSubmitted={loadCityData}
        />
      </>
    );
  }

  return (
    <div className="flex flex-col h-screen w-screen bg-[#FFF9F5] font-sans overflow-hidden text-[#202124]">
      <Header
        lang={lang}
        onSelectLang={handleSelectLang}
        activeView={activeView}
        onSelectView={handleSelectView}
        currentUser={currentUser}
        currentRole={currentRole}
        allowedOpsTabs={allowedOpsTabs}
        onOpenAuth={() => handleSelectView('login')}
        onOpenSOS={() => setIsSOSOpen(true)}
        onLogout={handleLogout}
        onGeolocate={handleGeolocate}
        wsStatus={wsStatus}
        operatingMode={operatingMode}
        incidentsCount={selectAlerts({ incidents, district: selectedDistrict, operatingMode }).totalCount}
      />

      {activeTrip.shareId && (
        <div role="status" className="text-xs text-center p-2 bg-orange-50 border-b border-orange-200 flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
          <span className={activeTrip.revokeError || shareWarning ? 'font-semibold text-red-700' : 'text-[#202124]'}>
            {activeTrip.revokeError || shareWarning || t(lang, 'share_banner_active')}
          </span>
          {activeTrip.expires && (
            <span className="text-[#737373]">
              ({formatRemainingTime(activeTrip.expires, shareClockMs, lang)})
            </span>
          )}
          <span className="text-[#737373]">
            {shareLastSentAt
              ? `${t(lang, 'share_last_sent')}: ${new Date(shareLastSentAt).toLocaleTimeString()}`
              : t(lang, 'share_not_sent_yet')}
          </span>
          <button
            type="button"
            className="font-bold underline text-red-700"
            onClick={() => handleEndTrip(true)}
          >
            {activeTrip.revokeError ? t(lang, 'share_retry_stop_btn') : t(lang, 'share_stop_btn')}
          </button>
          {(activeTrip.revokeError || shareWarning) && (
            <a href="tel:112" className="font-bold text-red-700 underline">
              {t(lang, 'share_call_112')}
            </a>
          )}
        </div>
      )}
      {!activeTrip.shareId && shareExpiredNotice && (
        <div role="status" className="text-xs text-center p-2 bg-amber-50 border-b border-amber-200 flex items-center justify-center gap-3">
          <span className="font-semibold text-amber-900">{t(lang, 'share_expired_notice')}</span>
          <button type="button" className="underline text-[#737373]" onClick={() => setShareExpiredNotice(false)}>
            {t(lang, 'sos_close')}
          </button>
        </div>
      )}
      {gpsBanner && activeView !== 'home' && (
        <div
          className={`px-4 py-1.5 text-xs font-semibold flex items-center justify-between border-b ${
            gpsBanner.ok
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          <span>{gpsBanner.text}</span>
          <button onClick={() => setGpsBanner(null)} className="text-[11px] underline">
            Dismiss
          </button>
        </div>
      )}

      {/* Role-Restricted Guard for Operational Modules */}
      {isOpsRestricted && (
        <div className="flex-1 flex items-center justify-center p-6 bg-[#FFF9F5]">
          <div className="raksha-card max-w-md w-full p-6 text-center space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-[#FCE9DD] text-[#E87532] flex items-center justify-center mx-auto">
              <ShieldAlert className="w-6 h-6" />
            </div>
            <h2 className="font-display text-lg font-extrabold text-[#202124]">
              Authorized Role Required
            </h2>
            <p className="text-xs text-[#737373]">
              <b>{opsRule.label}</b> is restricted to {opsRule.roles.join(', ')} accounts. Switch role or return to your safe navigation Home page.
            </p>
            <div className="flex gap-2 justify-center">
              <button
                type="button"
                onClick={() => handleSelectView('home')}
                className="px-4 py-2 rounded-xl bg-[#FFF9F5] border border-[#F0E5DD] text-xs font-bold text-[#202124] flex items-center gap-1.5"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Go Home</span>
              </button>
              <button
                type="button"
                onClick={() => handleSelectView('login')}
                className="px-4 py-2 rounded-xl raksha-btn-primary text-xs font-bold"
              >
                Switch Role
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 3. Main Home / Input Page */}
      {!isOpsRestricted && activeView === 'home' && (
        <HomeInputView
          lang={lang}
          currentUser={currentUser}
          currentCityId={currentCityId}
          onSelectCity={handleSelectCity}
          selectedDistrict={selectedDistrict}
          originNodeId={originNodeId}
          onSelectOrigin={handleSelectOriginNode}
          destNodeId={destNodeId}
          onSelectDest={setDestNodeId}
          userGpsCoords={userGpsCoords}
          userGpsMeta={userGpsMeta}
          gpsBanner={gpsBanner}
          onGeolocate={handleGeolocate}
          disasterType={disasterType}
          onSelectDisaster={setDisasterType}
          vehicleType={effectiveVehicleType}
          onSelectVehicle={setVehicleType}
          isVehicleLocked={userRole === 'field_crew'}
          priority={priority}
          onSelectPriority={(pId, sev) => {
            setPriority(pId);
            setPrioritySeverity(sev);
          }}
          waterDepth={waterDepth}
          onChangeWaterDepth={setWaterDepth}
          damageLevel={damageLevel}
          onChangeDamageLevel={setDamageLevel}
          debrisLevel={debrisLevel}
          onChangeDebrisLevel={setDebrisLevel}
          hospitals={hospitals}
          incidents={incidents}
          mapCenter={mapCenter}
          operatingMode={operatingMode}
          activeTrip={activeTrip}
          onResumeTrip={() => handleSelectView('route')}
          onOpenRoadStatus={() => handleSelectView('road-status')}
          onOpenSOS={() => setIsSOSOpen(true)}
          initialTravelMode={customRouteEndpoints?.travelMode}
          previousPlan={customRouteEndpoints}
          onFindSafeRoute={async (opts) => {
            ++routeRequest.current;
            setFindingRoute(true);
            setCustomRouteEndpoints(opts || null);
            setRouteData(null);
            handleSelectView('route');
          }}
        />
      )}

      {/* 4. Separate Route Output Page */}
      {!isOpsRestricted && activeView === 'route' && (
        <RouteOutputView
          travelMode={customRouteEndpoints?.travelMode || 'auto'}
          findingRoute={findingRoute}
          planned={Boolean(customRouteEndpoints)}
          lang={lang}
          currentUser={currentUser}
          assignedUnit={assignedUnit}
          currentCityId={currentCityId}
          disasterType={customRouteEndpoints?.effectiveHazard || (disasterType === 'auto' ? 'flood' : disasterType)}
          routeData={routeData}
          hospitals={hospitals}
          fleet={fleet}
          incidents={incidents}
          mapCenter={mapCenter}
          originCoords={originCoords}
          destCoords={destCoords}
          originName={originName}
          destName={destName}
          userGpsCoords={userGpsCoords}
          userGpsMeta={userGpsMeta}
          operatingMode={operatingMode}
          onGeolocate={handleGeolocate}
          vehicleType={effectiveVehicleType}
          priority={priority}
          onRecalculate={(override = null) =>
            recalculateRoute(
              override && customRouteEndpoints
                ? { ...customRouteEndpoints, ...override }
                : override || undefined
            )
          }
          onBackToHome={() => handleSelectView('home')}
          onOpenReport={() => setIsReportOpen(true)}
          activeTrip={activeTrip}
          shareLastSentAt={shareLastSentAt}
          shareWarning={shareWarning}
          onStartTrip={(shareId = null) =>
            setActiveTrip(prev => ({ ...prev, active: true, startedAt: new Date().toISOString(), shareId }))
          }
          onUpdateTripShare={(shareId, expires) => {
            setShareExpiredNotice(false);
            setShareLastSentAt(Date.now());
            setShareWarning('');
            setActiveTrip((prev) => ({ ...prev, shareId, expires, revokeError: null }));
          }}
          onEndTrip={handleEndTrip}
        />
      )}

      {/* 4b. Road Segment Status ("Is my road safe?") */}
      {!isOpsRestricted && activeView === 'road-status' && (
        <RoadStatusView
          lang={lang}
          operatingMode={operatingMode}
          onBackHome={() => handleSelectView('home')}
        />
      )}

      {/* 5. My Reports Page */}
      {!isOpsRestricted && activeView === 'reports' && (
        <MyReportsView onSelectCity={handleSelectCity}
          currentUser={currentUser}
          lang={lang}
          currentCityId={currentCityId}
          selectedState={selectedState}
          selectedDistrict={selectedDistrict}
          disasterType={disasterType}
          incidents={incidents}
          mapCenter={mapCenter}
          onRefreshIncidents={loadCityData}
        />
      )}

      {/* 6. Alerts, Nearby Hospitals & Shelters View */}
      {!isOpsRestricted && (activeView === 'alerts' || activeView === 'nearby' || activeView === 'citizen') && (
        <CitizenPortalView
          focusSection={activeView === 'nearby' ? 'nearby' : 'alerts'}
          currentCityId={currentCityId}
          selectedState={selectedState}
          selectedDistrict={selectedDistrict}
          routeData={routeData}
          hospitals={hospitals}
          fleet={fleet}
          incidents={incidents}
          mapCenter={mapCenter}
          originCoords={originCoords}
          destCoords={destCoords}
          originName={originName}
          destName={destName}
          onOpenSOS={() => setIsSOSOpen(true)}
          onGeolocate={handleGeolocate}
          disasterType={disasterType}
          onReportIncident={handleReportIncident}
          onFindRouteView={() => handleSelectView('home')}
          onOpenReportsView={() => handleSelectView('reports')}
          onOpenRoadStatus={() => handleSelectView('road-status')}
          lang={lang}
        />
      )}

      {/* 7. Profile Page */}
      {!isOpsRestricted && activeView === 'profile' && (
        <ProfileView key={currentUser?.user_id || "guest"}
          currentUser={currentUser}
          currentRole={currentRole}
          currentCityId={currentCityId}
          onSelectCity={handleSelectCity}
          onOpenAuth={() => handleSelectView('login')}
          onOpenGuide={() => setIsGuideOpen(true)}
          onOpenHackathonPitch={() => setIsPitchOpen(true)}
          onOpenSOS={() => setIsSOSOpen(true)}
          onLogout={handleLogout}
          onSelectView={handleSelectView}
          allowedOpsTabs={allowedOpsTabs}
        />
      )}

      {/* 8. Fleet Terminal (Field Crew+) */}
      {!isOpsRestricted && activeView === 'crew' && (
        <FleetTerminalView
          currentCityId={currentCityId}
          routeData={routeData}
          hospitals={hospitals}
          fleet={fleet}
          incidents={incidents}
          mapCenter={mapCenter}
          originCoords={originCoords}
          destCoords={destCoords}
          originName={originName}
          destName={destName}
          vehicleType={effectiveVehicleType}
          liveCrewDispatch={liveCrewDispatch}
          onReportIncident={handleReportIncident}
          selectedState={selectedState}
          selectedDistrict={selectedDistrict}
          wsStatus={wsStatus}
        />
      )}

      {/* 9. National Basins (Commander/Admin) */}
      {!isOpsRestricted && activeView === 'national' && (
        <NationalDashboardView
          onDeployRegion={(rid) => {
            handleSelectCity(rid);
            handleSelectView('officer');
          }}
        />
      )}

      {/* 10. Ops & Sensors (Commander/Admin) */}
      {!isOpsRestricted && activeView === 'ops' && (
        <OpsStatusView
          regionId={currentCityId}
          operatingMode={operatingMode}
          onModeChanged={(m) => setOperatingMode(m)}
          wsStatus={wsStatus}
        />
      )}

      {/* 11. Simulation Lab (Commander/Admin) */}
      {!isOpsRestricted && activeView === 'simulation' && (
        <EngineeringLabView onSwitchToOfficer={() => handleSelectView('officer')} />
      )}

      {/* 11b. Gov Transport Dashboard */}
      {!isOpsRestricted && activeView === 'transport' && (
        <GovTransportDashboardView currentCityId={currentCityId} currentUser={currentUser} />
      )}

      {/* 11c. Company Enterprise Dashboard */}
      {!isOpsRestricted && activeView === 'company' && (
        <CompanyDashboardView currentUser={currentUser} />
      )}

      {/* 12. Officer Command Center (Dispatcher+) */}
      {!isOpsRestricted && activeView === 'officer' && (
        <>
          <NationalAlertTicker currentRegion={currentCityId} disasterType={disasterType} />

          <div className="flex flex-1 overflow-hidden relative pb-16 md:pb-0">
            <TacticalSidebar
              statesList={statesList}
              selectedState={selectedState}
              onSelectState={handleSelectState}
              selectedDistrict={selectedDistrict}
              districtsList={districtsList}
              onSelectDistrict={handleSelectDistrict}
              nodes={
                currentNodes.length > 0
                  ? currentNodes
                  : Object.entries(NETWORK_NODES).map(([id, n]) => ({ id, ...n }))
              }
              originNode={originNodeId}
              onSelectOrigin={setOriginNodeId}
              destNode={destNodeId}
              onSelectDest={setDestNodeId}
              vehicleType={vehicleType}
              onSelectVehicle={setVehicleType}
              waterDepth={waterDepth}
              onChangeWaterDepth={setWaterDepth}
              damageLevel={damageLevel}
              onChangeDamageLevel={setDamageLevel}
              debrisLevel={debrisLevel}
              onChangeDebrisLevel={setDebrisLevel}
              vehicleEval={vehicleEval}
              onOpenSOS={() => setIsSOSOpen(true)}
              onOpenAuth={() => handleSelectView('login')}
              currentRole={currentRole}
            />

            <div className="flex-1 flex flex-col relative overflow-hidden">
              <RouteMetricsHUD
                routeData={routeData}
                vehicleProfile={VEHICLE_PROFILES[vehicleType]}
                originName={originName}
                destName={destName}
                onOpenReport={() => setIsReportOpen(true)}
                onVehiclePositionUpdate={setVehicleLivePos}
              />

              <div className="flex-1 relative">
                <MapView
                  regionCenter={mapCenter}
                  routeData={routeData}
                  hospitals={hospitals}
                  fleet={fleet}
                  incidents={incidents}
                  selectedIncident={selectedIncident}
                  onSelectIncident={setSelectedIncident}
                  originCoords={originCoords}
                  destCoords={destCoords}
                  originName={originName}
                  destName={destName}
                  vehicleLivePos={vehicleLivePos}
                  userGpsCoords={userGpsCoords}
                  vehicleProfile={VEHICLE_PROFILES[vehicleType]}
                  lang={lang}
                />

                {isCivilianMode && (
                  <div className="absolute top-20 right-4 z-30 max-w-sm pointer-events-auto">
                    <CivilianSafetyCard
                      recommendation={
                        routeData
                          ? {
                              primary_route: {
                                travel_time_min: routeData.safe_corridor?.estimated_transit_time_min || 15,
                                total_length_km: routeData.safe_corridor?.total_distance_km || 10,
                                max_water_depth_m: (waterDepth * 0.3) / 100,
                              },
                              assigned_hospital: {
                                name: destName,
                                beds_trauma_avail: 'Unknown',
                                beds_icu_avail: 'Unknown',
                                beds_general_avail: 'Unknown',
                              },
                              assigned_vehicle: {
                                callsign: 'Verified Emergency Corridor',
                              },
                            }
                          : null
                      }
                      disasterType={disasterType}
                      onOpenSOS={() => setIsSOSOpen(true)}
                    />
                  </div>
                )}
              </div>

              <TacticalDrawer
                routeData={routeData}
                fleet={fleet}
                incidents={incidents}
                regionId={currentCityId}
                onRefreshIncidents={loadCityData}
                realtimeTick={realtimeTick}
                currentUser={currentUser}
                onReportIncident={handleReportIncident}
                selectedState={selectedState}
                selectedDistrict={selectedDistrict}
              />
            </div>
          </div>
        </>
      )}

      {/* Global Modals */}
      <CivilianSOSModal currentUser={currentUser} key={currentUser?.user_id || "guest"}
        isOpen={isSOSOpen}
        onClose={() => setIsSOSOpen(false)}
        regionId={currentCityId}
        disasterType={disasterType}
        userGpsCoords={userGpsCoords}
        regionCenter={mapCenter}
        operatingMode={operatingMode}
        lang={lang}
        onReportSubmitted={loadCityData}
      />

      <GuideModal isOpen={isGuideOpen} onClose={() => setIsGuideOpen(false)} />

      <HackathonPitchModal
        isOpen={isPitchOpen}
        onClose={() => setIsPitchOpen(false)}
        onApplyScenario={handleApplyScenario}
        isCivilianMode={isCivilianMode}
        onToggleCivilianMode={() => setIsCivilianMode(!isCivilianMode)}
        onOpenSOS={() => setIsSOSOpen(true)}
      />

      <MissionReportModal
        isOpen={isReportOpen}
        onClose={() => setIsReportOpen(false)}
        routeData={routeData}
        selectedState={selectedState}
        selectedDistrict={selectedDistrict}
        originName={originName}
        destName={destName}
        vehicleType={vehicleType}
        vehicleProfile={VEHICLE_PROFILES[vehicleType]}
        disasterType={disasterType}
      />
    </div>
  );
}

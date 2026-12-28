import { alertArea, matchJourney } from '../api/journeyAlerts.js';
import TravelContext from './TravelContext';
import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  ArrowLeft,
  Navigation,
  Clock,
  Route,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  RefreshCw,
  ChevronDown,
  ChevronUp,
  Building2,
  Home,
  GitBranch,
  FileText,
  Play,
  Square,
  ShieldAlert,
  Truck,
  Volume2,
  VolumeX,
  Share2,
  PhoneCall,
} from 'lucide-react';
import MapView from './MapView';
import RainEstimateCard from './RainEstimateCard';
import { api } from '../api/client';
import { getDevicePosition, watchDevicePosition, classifyGpsQuality } from '../api/geolocation';
import {
  computeCurrentStepIndex,
  computeOffRouteStatus,
  matchClosuresToRoute,
  scoreAndRankAlternatives,
  shouldAutoReroute,
  isAllRoutesClosed,
} from '../api/navigationUtils';
import {
  checkVoiceAvailability,
  speakVoiceAlert,
  speakVoiceEvent,
  buildTurnInstruction,
  repeatLastVoiceAlert,
  stopVoiceAlert,
} from '../api/voiceAlerts';
import { getVehicleNavProfile, computeVehicleEtaMin, getProviderVehicleCapability } from '../api/vehicleNavigation';
import { buildDemoClosuresForRoute, formatDistanceAhead } from '../api/demoClosures';
import { VEHICLE_PROFILES } from '../api/embeddedEngine';
import { deriveRouteStatus, filterFacilitiesNearRoute, getDisplayEta, getRouteState } from '../api/reportUtils';
import { t } from '../api/i18n';
import {
  classifyShareError,
  formatRemainingTime,
  buildFamilyShareUrl,
} from '../api/sosShareStatus.mjs';
import { resolveHospitalCapacity, resolveShelterCapacity } from '../api/facilityStatus.mjs';

export default function RouteOutputView({
  lang = 'en',
  currentUser = null,
  assignedUnit = null,
  currentCityId,
  disasterType,
  routeData,
  hospitals = [],
  fleet = [],
  incidents = [],
  mapCenter,
  originCoords,
  destCoords,
  originName,
  destName,
  userGpsCoords,
  userGpsMeta = null,
  operatingMode = 'hybrid',
  onGeolocate = null,
  vehicleType,
  priority = 'normal',
  onRecalculate,
  onBackToHome,
  onOpenReport,
  activeTrip = { active: false, shareId: null },
  shareLastSentAt = null,
  shareWarning = '',
  onStartTrip = () => {},
  planned,
  findingRoute,
  travelMode,
  onUpdateTripShare = () => {},
  onEndTrip = () => {},
}) {
  const [showDetails, setShowDetails] = useState(false);
  const [showAlternativeFocus, setShowAlternativeFocus] = useState(false);
  const [selectedRouteIdx, setSelectedRouteIdx] = useState(0);
  const [isNavigating, setIsNavigating] = useState(Boolean(activeTrip.active));
  const [navStepIdx, setNavStepIdx] = useState(0);
  const [distToNextTurnM, setDistToNextTurnM] = useState(null);
  const [navPos, setNavPos] = useState(null);
  const [gpsMeta, setGpsMeta] = useState({ accuracy_m: null, updated_at: null, error: null, recovery: null, quality: null });
  const [rerouteNotice, setRerouteNotice] = useState(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [feed, setFeed] = useState(null);
  const [attempt, retry] = useState(0);
  const [shelters, setShelters] = useState([]);
  const [voiceMuted, setVoiceMuted] = useState(false);
  const [voiceNotice, setVoiceNotice] = useState('');
  const [lastVoiceText, setLastVoiceText] = useState('');
  const [showDemoClosures, setShowDemoClosures] = useState(false);
  const [shareDurationMin, setShareDurationMin] = useState(60);
  const [shareStatusMsg, setShareStatusMsg] = useState('');
  const [shareConsent, setShareConsent] = useState(false);
  const [shareHasError, setShareHasError] = useState(false);
  const [shareNowMs, setShareNowMs] = useState(() => Date.now());
  const stopWatchRef = useRef(null);
  const spokenAlertKeysRef = useRef(new Set());
  const offRouteCountRef = useRef(0);
  const lastRerouteAtRef = useRef(0);
  const lastGpsErrorRef = useRef(false);
  const arrivedSpokenRef = useRef(false);

  const emitVoiceText = React.useCallback(
    (text, opts = {}) => {
      if (!text) return;
      setLastVoiceText(text);
      const res = speakVoiceAlert(text, lang, voiceMuted, opts);
      if (!res.spoken && res.reason && res.reason !== 'Deduplicated recent alert.') {
        setVoiceNotice(res.reason);
      } else if (res.spoken) {
        setVoiceNotice('');
      }
    },
    [lang, voiceMuted]
  );

  const emitVoiceEvent = React.useCallback(
    (eventType, opts = {}) => {
      const res = speakVoiceEvent(eventType, lang, voiceMuted, opts);
      if (res.text) setLastVoiceText(res.text);
      if (!res.spoken && res.reason && res.reason !== 'Deduplicated recent alert.') {
        setVoiceNotice(res.reason);
      } else if (res.spoken) {
        setVoiceNotice('');
      }
    },
    [lang, voiceMuted]
  );

  const isCrew = currentUser?.role === 'field_crew';

  const destinationArea = alertArea(destCoords);
  const regionIds = [...new Set([destinationArea?.id,alertArea(originCoords)?.id].filter(Boolean))].join(',');
  const key = JSON.stringify([originCoords,destCoords,vehicleType,disasterType,attempt]);
  useEffect(() => {
    let active = true;
    api.getShelters(currentCityId).then(list=>{if(active)setShelters(Array.isArray(list)?list:[]);});
    return () => {active=false;};
  },[currentCityId]);
  useEffect(() => {
    if (!planned) return;
    let active = true;
    spokenAlertKeysRef.current.clear();
    const load = async () => {
      const groups=[];
      // The legacy backend shares a regional graph. Avoid parallel region switches.
      for (const id of regionIds.split(',').filter(Boolean)) {
        if(!active)return;
        const [forecast,reports]=await Promise.all([
          api.getPredictiveRouteAlerts(id,vehicleType,1.5),
          api.getIncidents(id,disasterType,{liveOnly:true}),
        ]);
        const area=[destinationArea,alertArea(originCoords)].find(city=>city?.id===id);
        groups.push({area,forecast,reports});
      }
      if(active)setFeed({key,groups});
    };
    const refresh = () => load().catch(()=>{if(active)setFeed({key,groups:[]});});
    refresh();
    const timer = setInterval(()=>{if (!document.hidden) refresh();},120000);
    return ()=>{active=false;clearInterval(timer);stopVoiceAlert();};
  },[key,regionIds,planned]);
  // Build ranked candidate routes (primary + all alternatives) from feed incidents before matching
  const feedIncidents = useMemo(() => {
    if (feed?.key !== key || !Array.isArray(feed.groups)) return [];
    const seen = new Set();
    const out = [];
    for (const g of feed.groups) {
      for (const r of g?.reports || []) {
        if (
          !r ||
          r.is_synthetic ||
          r.is_demo ||
          /simulation|synthetic|demo/i.test([r.data_origin, r.mode_badge, r.source].join(' ')) ||
          r.resolved_at ||
          ['resolved', 'closed', 'dismissed', 'cancelled'].includes(r.status) ||
          ['rejected', 'duplicate'].includes(r.verification_status) ||
          (r.expires_at && !(Date.parse(r.expires_at) > Date.now()))
        ) {
          continue;
        }
        const id = r.id || `${r.lat}:${r.lon}:${r.title || ''}`;
        if (seen.has(id)) continue;
        seen.add(id);
        out.push(r);
      }
    }
    return out;
  }, [feed, key]);

  // Reset selected route when a brand-new route response arrives
  useEffect(() => {
    setSelectedRouteIdx(0);
    setNavStepIdx(0);
    setDistToNextTurnM(null);
    offRouteCountRef.current = 0;
  }, [routeData]);

  // Optional DEMO road closures: OFF by default, disabled in live mode, never mixed with real feed data
  const demoClosures = useMemo(
    () =>
      buildDemoClosuresForRoute(routeData?.safe_corridor?.coordinates || [], {
        operatingMode,
        enabled: showDemoClosures,
      }),
    [routeData?.safe_corridor?.coordinates, operatingMode, showDemoClosures]
  );

  // Build ranked candidate routes (primary + all alternatives)
  const routeCandidates = useMemo(() => {
    if (!routeData?.safe_corridor) return [];
    const list = [{ label: 'Primary Route', ...routeData.safe_corridor }];
    const alts = Array.isArray(routeData.alternatives) && routeData.alternatives.length > 0
      ? routeData.alternatives
      : routeData.shortest_naive
      ? [{ label: 'Alternative Route', ...routeData.shortest_naive }]
      : [];
    alts.forEach((a, idx) => {
      if (a?.coordinates?.length > 1) {
        list.push({ label: a.label || `Alternative ${idx + 1}`, ...a });
      }
    });
    // Pass only real feed incidents for safety/closure status; demo closures only affect optional preview badge
    return scoreAndRankAlternatives(list, [...feedIncidents, ...demoClosures]);
  }, [routeData, feedIncidents, demoClosures]);

  const activeCandidate = routeCandidates[selectedRouteIdx] || routeCandidates[0] || routeData?.safe_corridor || null;
  const matched = useMemo(() => {
    const activePath = activeCandidate && routeData
      ? { ...routeData, safe_corridor: activeCandidate }
      : routeData;
    const selectedPath = showAlternativeFocus && activePath?.shortest_naive
      ? { ...activePath, safe_corridor: activePath.shortest_naive } : activePath;
    return matchJourney(feed?.key === key ? feed.groups : [], selectedPath, originCoords, destCoords);
  }, [feed, key, routeData, activeCandidate, originCoords, destCoords, showAlternativeFocus]);
  const activeAlerts = matched.alerts;
  const cityIncidents = matched.incidents.slice(0, 3);
  const realClosuresOnRoute = useMemo(
    () =>
      matchClosuresToRoute(
        matched.incidents || [],
        activeCandidate?.coordinates || [],
        0.3,
        navPos
      ),
    [matched.incidents, activeCandidate?.coordinates, navPos]
  );
  const demoClosuresOnRoute = useMemo(
    () =>
      showDemoClosures && operatingMode !== 'live'
        ? matchClosuresToRoute(demoClosures, activeCandidate?.coordinates || [], 0.3, navPos)
        : [],
    [showDemoClosures, operatingMode, demoClosures, activeCandidate?.coordinates, navPos]
  );
  const mapIncidents = useMemo(
    () =>
      showDemoClosures && operatingMode !== 'live' && demoClosures.length > 0
        ? [...matched.incidents, ...demoClosures]
        : matched.incidents,
    [matched.incidents, demoClosures, showDemoClosures, operatingMode]
  );
  const firstAlert = activeAlerts[0];
  const voiceText = firstAlert && (lang === 'hi'
    ? firstAlert.affected_corridor + ' के पास संभावित खतरा है। जानकारी की पुष्टि करें।'
    : 'Possible hazard near ' + firstAlert.affected_corridor + '. Check the latest conditions.');
  const effectiveRouteData = useMemo(() => {
    if (!routeData || !activeCandidate) return routeData;
    const otherAlt = routeCandidates.find((_, idx) => idx !== selectedRouteIdx) || null;
    return {
      ...routeData,
      safe_corridor: activeCandidate,
      shortest_naive: otherAlt || (selectedRouteIdx === 0 ? routeData.shortest_naive : null),
    };
  }, [routeData, activeCandidate, routeCandidates, selectedRouteIdx]);

  const allRoutesClosed = useMemo(
    () => isAllRoutesClosed(routeData, routeCandidates),
    [routeData, routeCandidates]
  );

  // Real HTTPS watchPosition tracking on Start Journey (no timer-driven simulated marker)
  useEffect(() => {
    if (stopWatchRef.current) {
      stopWatchRef.current();
      stopWatchRef.current = null;
    }
    if (!isNavigating) {
      setNavPos(null);
      offRouteCountRef.current = 0;
      return;
    }
    const avail = checkVoiceAvailability(lang);
    setVoiceNotice(avail.available ? '' : avail.reason);

    stopWatchRef.current = watchDevicePosition(
      (pos, mode) => {
        const nextLonLat = [pos.coords.longitude, pos.coords.latitude];
        const acc = pos.coords.accuracy != null ? Math.round(pos.coords.accuracy) : null;
        const ts = pos.timestamp || Date.now();
        const quality = classifyGpsQuality({
          accuracy_m: acc,
          timestamp: ts,
          mode,
          state: 'locked',
        });
        setNavPos(nextLonLat);
        if (lastGpsErrorRef.current) {
          lastGpsErrorRef.current = false;
          emitVoiceEvent('gps_signal_restored');
        }
        setGpsMeta({
          accuracy_m: acc,
          heading: pos.coords.heading != null && Number.isFinite(pos.coords.heading) ? pos.coords.heading : null,
          speed_mps: pos.coords.speed != null && Number.isFinite(pos.coords.speed) ? pos.coords.speed : null,
          mode,
          updated_at: new Date(ts).toISOString(),
          error: null,
          recovery: null,
          quality,
        });
      },
      (err) => {
        const quality = classifyGpsQuality({ state: err?.state || 'unavailable' });
        if (!lastGpsErrorRef.current) {
          lastGpsErrorRef.current = true;
          emitVoiceEvent('gps_signal_lost');
        }
        setGpsMeta((prev) => ({
          ...prev,
          error: err?.message || 'GPS weak/unavailable — showing last known position.',
          recovery: err?.recovery || null,
          quality,
        }));
      }
    );

    return () => {
      if (stopWatchRef.current) {
        stopWatchRef.current();
        stopWatchRef.current = null;
      }
    };
  }, [isNavigating, lang, activeTrip?.shareId, emitVoiceEvent]);

  // Live step progression + off-route detection & automatic rerouting
  useEffect(() => {
    if (!isNavigating || !navPos || !activeCandidate?.coordinates?.length) return;
    if (allRoutesClosed) return;

    const stepRes = computeCurrentStepIndex({
      gpsLonLat: navPos,
      segments: activeCandidate.segments || [],
      routeCoords: activeCandidate.coordinates,
      prevIdx: navStepIdx,
    });
    if (stepRes.stepIdx !== navStepIdx) {
      setNavStepIdx(stepRes.stepIdx);
      const nextSeg = (activeCandidate.segments || [])[stepRes.stepIdx];
      const prompt = buildTurnInstruction(nextSeg, lang, stepRes.distanceToNextTurnM);
      if (prompt) emitVoiceText(prompt);
    }
    if (stepRes.hasArrived && !arrivedSpokenRef.current) {
      arrivedSpokenRef.current = true;
      emitVoiceEvent('destination_reached', { force: true });
    }
    setDistToNextTurnM(stepRes.distanceToNextTurnM);

    const offRes = computeOffRouteStatus({
      gpsLonLat: navPos,
      routeCoords: activeCandidate.coordinates,
      accuracyM: gpsMeta.accuracy_m,
      consecutiveCount: offRouteCountRef.current,
    });
    offRouteCountRef.current = offRes.consecutiveCount;

    const activeClosures = matchClosuresToRoute(matched.incidents || [], activeCandidate.coordinates, 0.25, navPos);
    const decision = shouldAutoReroute({
      shouldTriggerOffRoute: offRes.shouldTriggerReroute,
      blockingClosures: activeClosures,
      lastRerouteAt: lastRerouteAtRef.current,
      cooldownMs: 25000,
    });

    if (decision.reroute) {
      lastRerouteAtRef.current = Date.now();
      offRouteCountRef.current = 0;

      // Prefer switching to a clear alternative route before re-querying network
      const clearAltIdx = routeCandidates.findIndex(
        (cand, idx) => idx !== selectedRouteIdx && cand.isEffectivelyPassable
      );
      if (decision.reason === 'road_closure' && clearAltIdx >= 0) {
        setSelectedRouteIdx(clearAltIdx);
        setShowAlternativeFocus(false);
        setNavStepIdx(0);
        setRerouteNotice({
          reason: 'road_closure',
          text: 'Road closure detected ahead. Switched automatically to a safer alternative route.',
          at: new Date().toISOString(),
        });
      } else {
        setRerouteNotice({
          reason: decision.reason,
          text:
            decision.reason === 'road_closure'
              ? 'Road closure detected on your route. Recalculating a safer route...'
              : `Off route (${offRes.distanceM} m away). Automatically rerouting from your live GPS...`,
          at: new Date().toISOString(),
        });
        onRecalculate?.({ originCoords: navPos, usingLiveGps: true });
      }
    }
  }, [
    isNavigating,
    navPos,
    activeCandidate,
    allRoutesClosed,
    gpsMeta.accuracy_m,
    matched.incidents,
    navStepIdx,
    routeCandidates,
    selectedRouteIdx,
    onRecalculate,
  ]);

  // Check voice availability whenever language changes (explicitly warns if no Hindi voice)
  useEffect(() => {
    const avail = checkVoiceAvailability(lang);
    setVoiceNotice(avail.available ? '' : avail.reason);
  }, [lang]);

  // Announce all-routes-closed safety warning
  useEffect(() => {
    if (!allRoutesClosed) return;
    emitVoiceEvent('all_routes_closed', { force: true });
  }, [allRoutesClosed, emitVoiceEvent]);

  // Announce reroutes and manual/auto route switches
  useEffect(() => {
    if (!rerouteNotice?.reason) return;
    if (rerouteNotice.reason === 'road_closure') emitVoiceEvent('road_closure_ahead', { force: true });
    else if (rerouteNotice.reason === 'demo_closure') emitVoiceEvent('demo_closure_ahead', { force: true });
    else if (rerouteNotice.reason === 'off_route') emitVoiceEvent('off_route', { force: true });
    else if (rerouteNotice.reason === 'manual_switch') emitVoiceEvent('switched_to_alternative', { force: true });
  }, [rerouteNotice?.at, rerouteNotice?.reason, emitVoiceEvent]);

  // Announce real closures ahead when navigating or demo closure when toggled ON
  useEffect(() => {
    const firstReal = realClosuresOnRoute.find((c) => c.isBlocking);
    if (firstReal && isNavigating) {
      const k = `closure:${firstReal.id}`;
      if (!spokenAlertKeysRef.current.has(k)) {
        spokenAlertKeysRef.current.add(k);
        emitVoiceEvent('road_closure_ahead', { force: true });
      }
    }
  }, [realClosuresOnRoute, isNavigating, emitVoiceEvent]);

  useEffect(() => {
    if (showDemoClosures && operatingMode !== 'live' && demoClosuresOnRoute.length > 0) {
      emitVoiceEvent('demo_closure_ahead', { force: true });
    }
  }, [showDemoClosures, operatingMode, demoClosuresOnRoute.length, emitVoiceEvent]);

  // Deduplicated voice alert on new route-relevant alerts (alert_id + version)
  useEffect(() => {
    if (!isNavigating || showAlternativeFocus) return;
    if (!voiceText || !firstAlert) return;
    const alertKey = voiceText + ':' + (firstAlert.version ?? 1);
    if (spokenAlertKeysRef.current.has(alertKey)) return;
    spokenAlertKeysRef.current.add(alertKey);
    emitVoiceText(voiceText);
  }, [isNavigating, firstAlert, voiceText, showAlternativeFocus, emitVoiceText]);

  const safe = activeCandidate || routeData?.safe_corridor;
  const alt = effectiveRouteData?.shortest_naive;
  const segments = safe?.segments || [];
  const routeStatus = useMemo(() => deriveRouteStatus(effectiveRouteData), [effectiveRouteData]);
  const routeState = useMemo(() => getRouteState(effectiveRouteData, vehicleType), [effectiveRouteData, vehicleType]);
  const displayEtaMin =
    vehicleType === 'heavy_vehicle' && routeState.showEta && !routeState.isBlocked && !routeState.isOutOfCoverage && !routeState.isInvalid
      ? computeVehicleEtaMin(safe?.total_distance_km, 'heavy_vehicle', routeData?.source === 'osrm' ? 0.85 : 0.7)
      : routeState.etaMin;
  const altEtaMin = useMemo(
    () => (alt ? getDisplayEta({ ...effectiveRouteData, safe_corridor: alt }, vehicleType) : null),
    [alt, effectiveRouteData, vehicleType]
  );
  const profile = VEHICLE_PROFILES[vehicleType] || getVehicleNavProfile(vehicleType);
  const vehicleCapability = useMemo(
    () => getProviderVehicleCapability({ vehicleId: vehicleType, routeData }),
    [vehicleType, routeData]
  );

  // Filter facilities strictly near the USER'S current location (<= 50 km region radius; fallback to nearest in-region)
  const userLocationAnchor = userGpsCoords || originCoords || mapCenter;
  const nearbyShelters = useMemo(() => {
    const within50 = filterFacilitiesNearRoute(shelters, null, userLocationAnchor, 50);
    const list = within50.length > 0 ? within50 : filterFacilitiesNearRoute(shelters, null, userLocationAnchor, 250);
    return list.slice(0, 3);
  }, [shelters, userLocationAnchor]);
  const nearbyHospitals = useMemo(() => {
    const within50 = filterFacilitiesNearRoute(hospitals, null, userLocationAnchor, 50);
    const list = within50.length > 0 ? within50 : filterFacilitiesNearRoute(hospitals, null, userLocationAnchor, 250);
    return list.slice(0, 3);
  }, [hospitals, userLocationAnchor]);

  const handleRecalc = async () => {
    setIsRefreshing(true);
    try {
      await onRecalculate?.();
      retry(n=>n+1);
    } finally {
      setIsRefreshing(false);
    }
  };

  const [link, setLink] = useState('');
  useEffect(() => {
    const tick = setInterval(() => setShareNowMs(Date.now()), activeTrip?.shareId ? 30000 : 60000);
    return () => clearInterval(tick);
  }, [activeTrip?.shareId]);
  const currentFix = async () => {
    try {
      const { pos } = await getDevicePosition();
      if (Date.now() - pos.timestamp <= 30000) return pos.coords;
    } catch { /* the user can retry */ }
    setShareHasError(true);
    setShareStatusMsg(t(lang, 'share_err_gps'));
    return null;
  };
  if (planned && findingRoute && !routeData) return (
    <div role="status" className="mx-auto my-12 p-6 rounded-2xl bg-white border border-orange-100 text-center">
      <RefreshCw className="mx-auto animate-spin text-orange-500 mb-2"/>
      <h2 className="font-bold">Finding your route…</h2>
      <p className="my-3 text-sm">{originName} → {destName}</p>
      <button className="underline" onClick={onBackToHome}>Edit journey</button>
    </div>
  );
  if (!planned || !routeData?.safe_corridor) {
    const pins=planned && originCoords && destCoords;
    const blocked=routeData?.both_routes_closed;
    const messages={
      rate_limited:'The road service is busy. Please retry shortly.',
      timeout:'The road service took too long. Retry with the same locations.',
      empty_routes:'No matching road was found. Try a nearby road entrance.',
      network_error:'Could not reach the road service. Check your connection and retry.'
    };
    return <div className="flex-1 flex flex-col min-h-0 overflow-auto pb-16 lg:pb-0">
      {pins && <div className="relative h-[44vh] min-h-[230px] flex-1">
        <MapView regionCenter={originCoords} originCoords={originCoords} destCoords={destCoords}
          originName={originName} destName={destName} vehicleProfile={profile}/>
      </div>}
      <div className="mx-auto my-4 p-5 rounded-2xl bg-white border border-orange-100 text-center max-w-lg" role="status">
        <h2 className="font-bold text-[#202124]">{!pins ? 'Plan your journey' : blocked ? 'All routes are closed — do not proceed' : 'Road directions unavailable'}</h2>
        {pins && <p className="text-sm mt-2">{originName} → {destName}</p>}
        <p className="my-3 text-sm">{!pins ? 'Select a starting location and destination.' : blocked ? (routeData?.message || 'All available corridors are closed or impassable. Stay in a safe area and call 112 if you need rescue.') :
          messages[routeData?.reason] || 'Only the start and destination are shown. No road route is confirmed.'}</p>
        {pins && !blocked && routeData?.straight_line_km != null && <p className="mb-3 text-xs">{routeData.straight_line_km} km straight-line distance · Not for navigation</p>}
        <div className="flex flex-wrap items-center justify-center gap-2">
          {blocked && (
            <a
              href="tel:112"
              className="inline-flex items-center gap-1.5 px-5 py-3 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold text-sm"
            >
              <PhoneCall className="w-4 h-4" />
              <span>Call 112 Emergency</span>
            </a>
          )}
          <button className="raksha-btn-primary px-5 py-3 rounded-xl" onClick={onBackToHome}>{pins?'Edit journey':'Plan route'}</button>
          {pins && <button disabled={isRefreshing} className="px-4 py-3 underline text-sm font-semibold" onClick={handleRecalc}>Retry route</button>}
        </div>
      </div>
    </div>;
  }
  const assignedIncident = incidents?.[0] || null;

  return (
    <div className="flex-1 flex flex-col lg:flex-row bg-[#FFF9F5] overflow-hidden pb-16 md:pb-0">
      {/* Map-First Main Canvas */}
      <div className="relative w-full lg:flex-1 h-[44vh] min-h-[290px] lg:h-full">
        <MapView
          regionCenter={mapCenter}
          routeData={effectiveRouteData}
          hospitals={nearbyHospitals}
          fleet={currentUser?.role && currentUser.role !== 'citizen' ? fleet : []}
          incidents={mapIncidents}
          originCoords={originCoords}
          destCoords={destCoords}
          originName={originName}
          destName={destName}
          vehicleLivePos={navPos}
          userGpsCoords={userGpsCoords}
          userGpsMeta={isNavigating ? gpsMeta : userGpsMeta}
          vehicleProfile={profile}
          highlightAlternative={showAlternativeFocus}
          hasBottomBanner={isNavigating && segments.length > 0 && routeStatus.allowNavigation && !routeStatus.isBlocked && !allRoutesClosed}
          onRequestGps={onGeolocate}
        />

        <div className="absolute top-3 left-3 right-16 z-20 flex flex-wrap items-center gap-2 pointer-events-none">
          <button
            type="button"
            onClick={onBackToHome}
            className="pointer-events-auto inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-white/95 hover:bg-white text-[#202124] border border-[#F0E5DD] shadow-md text-xs font-bold transition"
          >
            <ArrowLeft className="w-3.5 h-3.5 text-[#E87532]" />
            <span>Change Route</span>
          </button>

          <div className="pointer-events-auto hidden sm:inline-flex items-center gap-2 px-3.5 py-2 rounded-full bg-white/95 border border-[#F0E5DD] shadow-md text-xs font-semibold text-[#202124] max-w-md truncate">
            <span className="truncate">{originName}</span>
            <span className="text-[#F28C45] font-bold">→</span>
            <span className="truncate">{destName}</span>
          </div>
        </div>

        {/* Live Turn-by-Turn Banner (only when real road navigation is allowed) */}
        {isNavigating && segments.length > 0 && routeStatus.allowNavigation && !routeStatus.isBlocked && !allRoutesClosed && (
          <div className="absolute bottom-4 left-3 right-3 sm:left-4 sm:right-auto sm:max-w-sm z-20 bg-white/95 backdrop-blur-md border-2 border-[#F28C45] rounded-2xl p-3.5 shadow-xl">
            <div className="flex items-center justify-between gap-2 mb-1">
              <span className="text-[11px] font-extrabold uppercase tracking-wider text-[#E87532]">
                Guided Navigation Active
              </span>
              <span className="text-[11px] font-semibold text-[#737373]">
                Step {navStepIdx + 1} / {segments.length}
              </span>
            </div>
            <div className="text-sm font-bold text-[#202124] break-words">
              {segments[navStepIdx]?.road_name || segments[navStepIdx]?.name || 'Road Segment'}
            </div>
            <div className="text-xs text-[#737373] mt-0.5 flex items-center justify-between gap-2">
              <span>{segments[navStepIdx]?.distance_km} km • ~{segments[navStepIdx]?.transit_time_min} min</span>
              {distToNextTurnM != null && (
                <span className="font-bold text-[#E87532]">
                  {distToNextTurnM >= 1000 ? `${(distToNextTurnM / 1000).toFixed(1)} km` : `${distToNextTurnM} m`} ahead
                </span>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Right / Bottom Route Summary Card (Single SOS in Header only — Issue 16) */}
      <div className="w-full lg:w-[440px] xl:w-[470px] flex-1 lg:flex-initial lg:h-full overflow-y-auto bg-white border-t lg:border-t-0 lg:border-l border-[#F0E5DD] rounded-t-3xl lg:rounded-none shadow-2xl lg:shadow-none -mt-3 lg:mt-0 relative z-20 p-5 space-y-4">
        {/* Crew Context Banner (Issues 23 & 24) */}
        {isCrew && (
          <div className="p-3.5 rounded-2xl bg-[#FCE9DD]/75 border border-[#F6B17A] space-y-1.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="font-extrabold text-[#E87532] flex items-center gap-1.5">
                <Truck className="w-4 h-4" />
                Unit {assignedUnit?.unit_id || currentUser?.unit_id || 'AMB-01'} ({profile.name})
              </span>
              <span className="px-2 py-0.5 rounded-full bg-white border border-[#F0E5DD] text-[10px] font-extrabold uppercase text-emerald-700">
                {(assignedUnit?.crew_status || assignedUnit?.status || 'EN_ROUTE').replace('_', ' ')}
              </span>
            </div>
            <div className="text-[#202124]">
              Destination: <b>{destName}</b> • Priority: <b className="uppercase">{priority}</b>
            </div>
            {assignedIncident && (
              <div className="text-[11px] text-[#737373]">
                Active Incident: {assignedIncident.title} ({assignedIncident.severity})
              </div>
            )}
          </div>
        )}

        {/* Single Consolidated Out-of-Coverage / Reference Warning + Actionable Destination (A4) */}
        {routeState.isOutOfCoverage ? (
          <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-300 text-amber-950 text-xs space-y-2.5">
            <div className="flex items-start gap-2 font-semibold">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <span>
                This destination is {Math.round(Number(routeData?.straight_line_km || 0))} km away (straight-line). RakshaPath safety checks cover 50 km around your region, so ETA and hazard safety are unavailable. The road line shown is for reference only.
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onBackToHome}
                className="px-3 py-1.5 rounded-xl bg-white border border-amber-400 text-amber-950 font-bold text-[11px] hover:bg-amber-100"
              >
                {t(lang, 'change_destination')}
              </button>
              {nearbyHospitals.length > 0 ? (
                nearbyHospitals.slice(0, 3).map((h, i) => (
                  <button
                    key={h.id || i}
                    type="button"
                    onClick={() => onBackToHome?.({ suggestedHospital: h })}
                    className="px-3 py-1.5 rounded-xl bg-[#FCE9DD] border border-[#F28C45] text-[#9A3412] font-bold text-[11px] hover:bg-[#F6B17A]/40"
                  >
                    {h.name} ({h.distance_km ?? '?'} km • DEMO)
                  </button>
                ))
              ) : (
                <span className="text-[11px] text-amber-900">{t(lang, 'no_hospitals_in_region')}</span>
              )}
            </div>
            {routeData?.source === 'osrm' && (
              <div className="text-[11px] text-amber-900">Hazard Information Unavailable (road path only — proceed with caution).</div>
            )}
          </div>
        ) : routeStatus.isEstimated ? (
          <div className="p-3 rounded-2xl bg-yellow-50 border border-yellow-300 text-yellow-950 text-xs font-semibold flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-yellow-700 shrink-0 mt-0.5" />
            <span>
              {routeData?.banner || 'Road geometry from OSRM; live flood hazards estimated.'}
            </span>
          </div>
        ) : null}

        {/* Single Source of Truth Status Header (A3) */}
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <span
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border ${routeStatus.badgeClass}`}
            >
              {routeStatus.code === 'safe' ? (
                <CheckCircle2 className="w-3.5 h-3.5" />
              ) : routeStatus.isBlocked ? (
                <XCircle className="w-3.5 h-3.5" />
              ) : (
                <AlertTriangle className="w-3.5 h-3.5" />
              )}
              <span>{routeStatus.label}</span>
            </span>

            <span className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-[#FFF9F5] border border-[#F0E5DD] text-[#737373]">
              {routeData?.is_road_verified
                ? 'Road geometry available'
                : routeData?.source === 'osrm'
                ? 'OSRM road route'
                : 'Straight-line estimate'}
            </span>

            <span
              className={`px-2.5 py-1 rounded-full text-[11px] font-bold border ${
                vehicleCapability.level === 'unverified'
                  ? 'bg-amber-50 text-amber-900 border-amber-300'
                  : 'bg-sky-50 text-sky-900 border-sky-200'
              }`}
            >
              {vehicleCapability.badge}
            </span>
          </div>

          <h1 className="font-display text-lg sm:text-xl font-extrabold text-[#202124] mt-2 leading-snug">
            {routeState.title}
          </h1>
          <p className="text-xs text-[#737373] mt-0.5 break-words">
            {profile.name} • {routeStatus.code === 'safe' ? 'Road conditions are not independently verified.' : routeStatus.reason}
          </p>
          {vehicleCapability.warning && (
            <div
              role="note"
              className={`mt-2 p-2.5 rounded-xl border text-[11px] flex items-start gap-2 ${
                vehicleType === 'heavy_vehicle'
                  ? 'bg-red-50 border-red-300 text-red-950 font-semibold'
                  : 'bg-amber-50 border-amber-200 text-amber-950'
              }`}
            >
              <AlertTriangle
                className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${
                  vehicleType === 'heavy_vehicle' ? 'text-red-700' : 'text-amber-700'
                }`}
              />
              <span>{vehicleCapability.warning}</span>
            </div>
          )}
          <TravelContext mode={travelMode} region={currentCityId} />
          {(originCoords || destCoords) && (
            <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-2">
              <RainEstimateCard coords={originCoords} label={t(lang, 'rain_origin_label')} lang={lang} compact />
              <RainEstimateCard coords={destCoords} label={t(lang, 'rain_dest_label')} lang={lang} compact />
            </div>
          )}
        </div>

        {/* Always 3 Key Stats Cards: Distance, ETA (or Unavailable), Status (A1 & A2) */}
        {safe ? (
          <div className="grid grid-cols-3 gap-2.5">
            <div className="p-3 rounded-2xl bg-[#FFF9F5] border border-[#F0E5DD]">
              <div className="flex items-center gap-1 text-[11px] font-semibold text-[#737373]">
                <Route className="w-3.5 h-3.5 text-[#F28C45]" />
                <span>Distance</span>
              </div>
              <div className="text-base sm:text-lg font-extrabold text-[#202124] mt-1">
                {safe.total_distance_km} km
              </div>
              <div className="text-[10px] text-[#737373]">{routeState.distanceKind}</div>
            </div>

            <div className="p-3 rounded-2xl bg-[#FFF9F5] border border-[#F0E5DD]" title={displayEtaMin == null ? routeStatus.reason : undefined}>
              <div className="flex items-center gap-1 text-[11px] font-semibold text-[#737373]">
                <Clock className="w-3.5 h-3.5 text-[#F28C45]" />
                <span>Est. Arrival</span>
              </div>
              <div className="text-sm sm:text-base font-extrabold text-[#202124] mt-1">
                {displayEtaMin != null ? `${displayEtaMin} min` : t(lang, 'eta_unavailable')}
              </div>
            </div>

            <div className="p-3 rounded-2xl bg-[#FFF9F5] border border-[#F0E5DD]">
              <div className="flex items-center gap-1 text-[11px] font-semibold text-[#737373]">
                <Navigation className="w-3.5 h-3.5 text-[#F28C45]" />
                <span>Status</span>
              </div>
              <div className="text-sm font-extrabold text-[#202124] mt-1.5">
                {routeState.isOutOfCoverage
                  ? 'Out of coverage'
                  : routeState.isBlocked
                  ? 'Blocked'
                  : routeStatus.isEstimated
                  ? 'Estimated'
                  : 'Advisory'}
              </div>
            </div>
          </div>
        ) : (
          <div className="p-4 rounded-2xl bg-red-50 border border-red-200 text-xs text-red-900 space-y-1">
            <div className="font-bold">Route unavailable.</div>
            <div>{routeStatus.reason}</div>
          </div>
        )}

        {/* Primary & Secondary Action Buttons */}
        <div className="space-y-2.5">
          {rerouteNotice && (
            <div
              role="status"
              className="p-3 rounded-2xl bg-sky-50 border border-sky-300 text-sky-950 text-xs flex items-start justify-between gap-2"
            >
              <div>
                <div className="font-bold">Route Updated Automatically</div>
                <div className="text-[11px] mt-0.5">{rerouteNotice.text}</div>
              </div>
              <button
                type="button"
                onClick={() => setRerouteNotice(null)}
                className="text-[11px] font-bold underline shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          {allRoutesClosed ? (
            <div className="p-3.5 rounded-2xl bg-red-50 border-2 border-red-300 text-xs text-red-950 space-y-2">
              <div className="font-extrabold flex items-center gap-1.5">
                <XCircle className="w-4 h-4 text-red-700 shrink-0" />
                <span>All available routes are closed — do not proceed.</span>
              </div>
              <p className="text-[11px] text-red-900">
                Turn guidance has been stopped for safety. Wait in a safe location, check official local updates, or call emergency services.
              </p>
              <a
                href="tel:112"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold text-xs"
              >
                <PhoneCall className="w-3.5 h-3.5" />
                <span>Call 112 Emergency</span>
              </a>
            </div>
          ) : isNavigating || (routeStatus.allowNavigation && !routeStatus.isBlocked && !routeData?.both_routes_closed) ? (
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  if (isNavigating) {
                    setIsNavigating(false);
                    stopVoiceAlert();
                    onEndTrip();
                  } else {
                    setIsNavigating(true);
                    onStartTrip(activeTrip?.shareId || null);
                  }
                }}
                disabled={!safe && !isNavigating}
                className="flex-1 py-3.5 rounded-2xl raksha-btn-primary font-bold text-sm flex items-center justify-center gap-2 disabled:opacity-50"
              >
                {isNavigating ? <Square className="w-4 h-4 fill-current" /> : <Play className="w-4 h-4 fill-current" />}
                <span>{isNavigating ? 'End Trip' : 'Start Journey'}</span>
              </button>
              <a
                href="tel:112"
                className="px-4 py-3.5 rounded-2xl bg-red-600 hover:bg-red-700 text-white font-bold text-xs flex items-center justify-center gap-1.5 shrink-0"
              >
                <PhoneCall className="w-4 h-4" />
                <span>112</span>
              </a>
            </div>
          ) : (
            <div className="p-3 rounded-2xl bg-red-50 border border-red-200 text-xs text-red-900 space-y-2">
              <div className="font-bold">This route is blocked — turn guidance stopped.</div>
              <a
                href="tel:112"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-red-600 text-white font-bold text-xs"
              >
                <PhoneCall className="w-3.5 h-3.5" />
                <span>Call 112 Emergency</span>
              </a>
            </div>
          )}

          {gpsMeta.error && (
            <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-900 space-y-1">
              <div className="font-bold">{gpsMeta.error}</div>
              {gpsMeta.recovery && <div>{gpsMeta.recovery}</div>}
              <div className="flex items-center justify-between gap-2 pt-0.5">
                {gpsMeta.updated_at && <span>Last fix: {new Date(gpsMeta.updated_at).toLocaleTimeString()}</span>}
                {onGeolocate && (
                  <button type="button" onClick={onGeolocate} className="font-bold underline">
                    Retry GPS
                  </button>
                )}
              </div>
            </div>
          )}

          {routeData?.shares_critical_crossing && routeData?.shared_crossings?.length > 0 && (
            <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-300 text-[11px] text-amber-950 font-semibold">
              Shared Crossing Warning: Primary &amp; backup routes share {routeData.shared_crossings.join(', ')}.
            </div>
          )}

          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => setShowDetails(!showDetails)}
              className={`py-2.5 px-2 rounded-xl border text-xs font-bold flex items-center justify-center gap-1 transition ${
                showDetails
                  ? 'bg-[#FCE9DD] border-[#F28C45] text-[#E87532]'
                  : 'bg-[#FFF9F5] border-[#F0E5DD] text-[#202124] hover:border-[#F6B17A]'
              }`}
            >
              <span>Route Details</span>
              {showDetails ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>

            <button
              type="button"
              disabled={routeCandidates.length < 2 && !alt}
              onClick={() => {
                if (routeCandidates.length > 1) {
                  const nextIdx = (selectedRouteIdx + 1) % routeCandidates.length;
                  setSelectedRouteIdx(nextIdx);
                  setShowAlternativeFocus(false);
                  setNavStepIdx(0);
                  setRerouteNotice({
                    reason: 'manual_switch',
                    text: `Switched to ${routeCandidates[nextIdx]?.label || `Alternative ${nextIdx}`}.`,
                    at: new Date().toISOString(),
                  });
                } else {
                  setShowAlternativeFocus(!showAlternativeFocus);
                }
              }}
              className={`py-2.5 px-2 rounded-xl border text-xs font-bold flex items-center justify-center gap-1 transition disabled:opacity-45 ${
                showAlternativeFocus || selectedRouteIdx > 0
                  ? 'bg-[#FCE9DD] border-[#F28C45] text-[#E87532]'
                  : 'bg-[#FFF9F5] border-[#F0E5DD] text-[#202124] hover:border-[#F6B17A]'
              }`}
            >
              <GitBranch className="w-3.5 h-3.5" />
              <span>Alt Route</span>
            </button>

            <button
              type="button"
              onClick={handleRecalc}
              disabled={isRefreshing}
              className="py-2.5 px-2 rounded-xl bg-[#FFF9F5] border border-[#F0E5DD] hover:border-[#F6B17A] text-[#202124] text-xs font-bold flex items-center justify-center gap-1 transition"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
              <span>{t(lang, 'recalculate')}</span>
            </button>
          </div>
        </div>

        {/* Ranked Route Options & Switcher (Primary + Safe Alternatives) */}
        {routeCandidates.length > 1 ? (
          <div className="space-y-2">
            <div className="text-xs font-bold text-[#202124]">
              Available Routes ({routeCandidates.length}) — tap to switch
            </div>
            {routeCandidates.map((cand, idx) => {
              const isSelected = idx === selectedRouteIdx;
              const candEta =
                vehicleType === 'heavy_vehicle' && routeState.showEta && !routeState.isOutOfCoverage && !routeState.isInvalid
                  ? computeVehicleEtaMin(cand.total_distance_km, 'heavy_vehicle', routeData?.source === 'osrm' ? 0.85 : 0.7)
                  : getDisplayEta({ ...routeData, safe_corridor: cand }, vehicleType);
              const isCandBlocked = cand.is_fully_passable === false || cand.liveBlockingCount > 0;
              return (
                <button
                  key={`${cand.label}-${idx}`}
                  type="button"
                  onClick={() => {
                    setSelectedRouteIdx(idx);
                    setShowAlternativeFocus(false);
                    setNavStepIdx(0);
                    setRerouteNotice({
                      reason: 'manual_switch',
                      text: `Switched to ${cand.label || `Route ${idx + 1}`}.`,
                      at: new Date().toISOString(),
                    });
                  }}
                  className={`w-full text-left p-3.5 rounded-2xl border transition ${
                    isSelected
                      ? 'bg-[#FCE9DD]/65 border-[#F28C45] shadow-sm'
                      : 'bg-[#FFF9F5] border-[#F0E5DD] hover:border-[#F6B17A]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs font-bold text-[#202124]">
                      {isSelected ? '✓ ' : ''}
                      {idx === 0 ? 'Recommended Option' : `Alternative ${idx}`}
                      {cand.label && idx > 0 ? ` · ${cand.label}` : ''}
                    </div>
                    <span
                      className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                        isCandBlocked
                          ? 'bg-red-100 text-red-700'
                          : cand.demoBlockingCount > 0
                          ? 'bg-amber-100 text-amber-900'
                          : routeData?.is_road_verified
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-amber-100 text-amber-900'
                      }`}
                    >
                      {isCandBlocked
                        ? 'Blocked / Closure'
                        : cand.demoBlockingCount > 0
                        ? 'DEMO Closure Hit'
                        : routeData?.is_road_verified
                        ? 'No reported closure'
                        : 'Closures unverified'}
                    </span>
                  </div>
                  <div className="text-xs text-[#737373] mt-1 break-words leading-relaxed">
                    {cand.total_distance_km} km {routeState.distanceKind} • {candEta != null ? `~${candEta} min` : t(lang, 'eta_unavailable')}
                    {isCandBlocked
                      ? ' • Avoid this route'
                      : cand.segments?.length
                      ? ` • ${cand.segments.length} steps`
                      : ' • Conditions unverified'}
                  </div>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="p-3 rounded-2xl bg-[#FFF9F5] border border-[#F0E5DD] text-xs text-[#737373]">
            No distinct alternative route is available for this origin/destination pair.
          </div>
        )}

        {/* Expanded Turn-by-Turn Segments */}
        {showDetails && (
          <div className="p-3.5 rounded-2xl bg-[#FFF9F5] border border-[#F0E5DD] space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-[#202124]">Turn-by-Turn Steps ({segments.length})</span>
              {onOpenReport && (
                <button
                  type="button"
                  onClick={onOpenReport}
                  className="text-[11px] font-bold text-[#E87532] flex items-center gap-1 hover:underline"
                >
                  <FileText className="w-3 h-3" />
                  <span>Brief</span>
                </button>
              )}
            </div>
            {segments.length === 0 ? (
              <p className="text-xs text-[#737373]">Segment breakdown unavailable for direct link.</p>
            ) : (
              <div className="space-y-2 max-h-52 overflow-y-auto pr-1">
                {segments.map((seg, idx) => (
                  <div
                    key={idx}
                    className="p-2.5 rounded-xl bg-white border border-[#F0E5DD] flex items-center justify-between text-xs gap-2"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-[#202124] break-words">
                        {idx + 1}. {seg.road_name || seg.name || 'Road Segment'}
                      </div>
                      <div className="text-[11px] text-[#737373]">
                        {seg.distance_km} km • {displayEtaMin != null ? `${seg.transit_time_min} min` : t(lang, 'eta_unavailable')}
                      </div>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${
                        !routeData?.is_road_verified
                          ? 'bg-amber-50 text-amber-800'
                          : seg.is_passable !== false
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'bg-red-50 text-red-700'
                      }`}
                    >
                      {!routeData?.is_road_verified
                        ? 'Unverified'
                        : seg.is_passable !== false
                        ? 'Clear'
                        : 'Blocked'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Road Closure & Corridor Alerts (real data strictly separated from optional DEMO preview) */}
        <div className="p-3.5 rounded-2xl bg-[#FFF9F5] border border-[#F0E5DD] space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold text-[#202124] flex items-center gap-1.5">
              <ShieldAlert className="w-4 h-4 text-[#E87532]" />
              Road Closure &amp; Hazard Alerts
            </span>
            <span className="text-[10px] font-semibold text-[#737373]">
              {showAlternativeFocus ? 'Near alternative' : 'Near route'} · {routeData?.is_road_verified ? 'Regional graph' : 'Closures unverified'}
            </span>
          </div>
          <p className="text-xs text-[#737373]">
            Destination · {destName}{destinationArea ? ' · ' + destinationArea.name : ''}
          </p>

          {routeStatus.isBlocked ? (
            <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-900">
              {routeStatus.reason}
            </div>
          ) : realClosuresOnRoute.length === 0 && activeAlerts.length === 0 && cityIncidents.length === 0 ? (
            <p className="text-xs text-[#737373]">
              {feed?.key !== key
                ? 'Checking route alerts…'
                : 'No verified or reported road closures found near this route. Coverage is incomplete — do not assume roads are clear or safe.'}
            </p>
          ) : (
            <div className="space-y-1.5">
              {realClosuresOnRoute.filter((c) => c.isBlocking).map((cl) => (
                <div key={cl.id} className="p-2.5 rounded-xl bg-red-50 border border-red-300 text-xs text-red-950 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-extrabold">✖ ROAD CLOSED</span>
                    <span className="px-1.5 py-0.5 rounded bg-red-200 text-red-900 text-[10px] font-bold">
                      {cl.verification_status || 'REPORTED'}
                    </span>
                  </div>
                  <div className="font-semibold">{cl.title || cl.affected_road || 'Reported closure'}</div>
                  <div className="text-[11px] text-red-900">
                    {formatDistanceAhead(cl.distanceAheadKm) || 'Near route'} • Avoid this corridor
                  </div>
                  <div className="flex flex-wrap gap-2 pt-1">
                    {routeCandidates.length > 1 && (
                      <button
                        type="button"
                        onClick={() => {
                          const altIdx = routeCandidates.findIndex((_, i) => i !== selectedRouteIdx);
                          if (altIdx >= 0) {
                            setSelectedRouteIdx(altIdx);
                            setShowAlternativeFocus(false);
                            setNavStepIdx(0);
                          }
                        }}
                        className="px-2.5 py-1 rounded-lg bg-white border border-red-300 text-red-900 font-bold text-[11px]"
                      >
                        Switch to Alternative
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleRecalc}
                      className="px-2.5 py-1 rounded-lg bg-red-600 text-white font-bold text-[11px]"
                    >
                      Reroute
                    </button>
                  </div>
                </div>
              ))}
              {activeAlerts.slice(0, 2).map((a) => (
                <div key={a.alert_id} className="p-2 rounded-xl bg-orange-50 border border-orange-200 text-xs text-orange-900">
                  <div className="font-bold">{a.areaLabel} · {a.affected_corridor}</div>
                  <div className="text-[11px]">{a.summary}</div>
                </div>
              ))}
              {cityIncidents.filter((inc) => !realClosuresOnRoute.some((c) => c.isBlocking && c.id === inc.id)).map((inc) => (
                <div key={inc.id} className="p-2 rounded-xl bg-white border border-[#F0E5DD] text-xs">
                  <div className="font-semibold text-[#202124]">{inc.areaLabel} · {inc.title || inc.affected_road || inc.description || 'Reported incident'}</div>
                  <div className="text-[11px] text-[#737373]">
                    Severity {inc.severity} • {inc.verification_status || 'Unverified'}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Opt-in DEMO closure preview (strictly off by default, never mixed with real data, hidden in LIVE mode) */}
          {operatingMode !== 'live' && (
            <div className="pt-2 border-t border-[#F0E5DD] space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-[#737373]">
                  Testing only (not real data)
                </span>
                <button
                  type="button"
                  onClick={() => setShowDemoClosures((v) => !v)}
                  className={`px-2.5 py-1 rounded-lg border text-[11px] font-bold transition ${
                    showDemoClosures
                      ? 'bg-amber-100 border-amber-400 text-amber-950'
                      : 'bg-white border-[#F0E5DD] text-[#202124] hover:border-[#F6B17A]'
                  }`}
                >
                  {showDemoClosures ? 'Hide DEMO Closure' : 'Preview DEMO Closure'}
                </button>
              </div>
              {showDemoClosures && (
                <div className="space-y-1.5">
                  {demoClosuresOnRoute.length > 0 ? (
                    demoClosuresOnRoute.map((dc) => (
                      <div key={dc.id} className="p-2.5 rounded-xl bg-amber-50 border-2 border-amber-400 text-xs text-amber-950 space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-extrabold">✖ {dc.title}</span>
                          <span className="px-1.5 py-0.5 rounded bg-amber-300 text-amber-950 text-[10px] font-extrabold">
                            DEMO
                          </span>
                        </div>
                        <div className="text-[11px]">
                          {formatDistanceAhead(dc.distanceAheadKm) || 'Along sample route'} • Simulated only, not a real closure.
                        </div>
                        {routeCandidates.length > 1 && (
                          <button
                            type="button"
                            onClick={() => {
                              const altIdx = routeCandidates.findIndex(
                                (c, i) => i !== selectedRouteIdx && c.demoBlockingCount === 0
                              );
                              const fallbackIdx = routeCandidates.findIndex((_, i) => i !== selectedRouteIdx);
                              const nextIdx = altIdx >= 0 ? altIdx : fallbackIdx;
                              if (nextIdx >= 0) {
                                setSelectedRouteIdx(nextIdx);
                                setShowAlternativeFocus(false);
                                setNavStepIdx(0);
                                setRerouteNotice({
                                  reason: 'demo_closure',
                                  text: 'Switched to alternative route (DEMO closure preview active).',
                                  at: new Date().toISOString(),
                                });
                              }
                            }}
                            className="px-2.5 py-1 rounded-lg bg-white border border-amber-500 text-amber-950 font-bold text-[11px]"
                          >
                            Switch to Alternative
                          </button>
                        )}
                      </div>
                    ))
                  ) : (
                    <div className="p-2 rounded-xl bg-amber-50 border border-amber-300 text-[11px] text-amber-950">
                      <b>DEMO:</b> Simulated closure is active on the primary corridor — this selected route avoids the DEMO point. Real road conditions remain unverified.
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Nearby Facilities filtered by distance from route (Issues 8 & 17) */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-xs font-bold text-[#202124]">{t(lang, 'fac_nearby_title')}</span>
            <span className="text-[10px] text-[#737373]">{t(lang, 'fac_expiry_rule')}</span>
          </div>

          {nearbyShelters.length === 0 && nearbyHospitals.length === 0 ? (
            <div className="p-3 rounded-2xl bg-[#FFF9F5] border border-[#F0E5DD] text-xs text-[#737373]">
              {t(lang, 'fac_no_local_data')}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2">
              {nearbyShelters.map((s, idx) => {
                const sc = resolveShelterCapacity(s, shareNowMs, lang);
                return (
                  <div key={s.id || idx} className="p-3 rounded-2xl bg-[#FFF9F5] border border-[#F0E5DD] space-y-1.5 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-8 h-8 rounded-xl bg-[#FCE9DD] text-[#E87532] flex items-center justify-center shrink-0">
                          <Home className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <div className="font-bold text-[#202124] break-words">{s.name}</div>
                          <div className="text-[11px] text-[#737373]">
                            {s.distance_km != null ? `${s.distance_km} km • ` : ''}
                            {t(lang, 'fac_status')}: <b>{sc.statusLabel}</b> • {t(lang, 'fac_capacity')}: <b>{sc.capacityAvailable}</b> / {sc.capacityTotal}
                          </div>
                        </div>
                      </div>
                      <span
                        className={`px-2 py-0.5 rounded-lg border text-[10px] font-extrabold shrink-0 ${
                          sc.isVerifiedLive
                            ? 'bg-emerald-100 text-emerald-900 border-emerald-300'
                            : 'bg-amber-100 text-amber-950 border-amber-400'
                        }`}
                      >
                        {sc.isDemo ? t(lang, 'fac_demo_badge') : sc.isExpired ? t(lang, 'fac_expired_badge') : t(lang, 'fac_live_verified')}
                      </span>
                    </div>
                    <div className="text-[10px] text-[#737373] pl-10 space-y-0.5">
                      <div>{t(lang, 'fac_source')}: <b>{sc.sourceLabel}</b></div>
                      <div>{t(lang, 'fac_last_updated')}: <b>{sc.lastUpdatedLabel}</b></div>
                      <div>{t(lang, 'fac_call_to_confirm')}</div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 pl-10">
                      {sc.phone.showCallButton ? (
                        <a
                          href={`tel:${sc.phone.number}`}
                          className="px-2.5 py-1 rounded-lg bg-white border border-[#F0E5DD] text-[#202124] font-bold text-[11px] inline-flex items-center gap-1"
                        >
                          <PhoneCall className="w-3 h-3 text-[#E87532]" /> {t(lang, 'fac_call_facility')} {sc.phone.number}
                        </a>
                      ) : (
                        <span className="px-2 py-0.5 rounded bg-white border border-amber-200 text-amber-900 text-[10px] font-semibold">
                          {sc.phone.hasNumber ? `${sc.phone.number} (${t(lang, 'fac_phone_unverified')})` : t(lang, 'fac_phone_unverified')}
                        </span>
                      )}
                      <a href="tel:112" className="px-2.5 py-1 rounded-lg bg-red-600 text-white font-bold text-[11px]">
                        {t(lang, 'fac_call_112')}
                      </a>
                      <a href="tel:108" className="px-2.5 py-1 rounded-lg bg-white border border-red-200 text-red-700 font-bold text-[11px]">
                        {t(lang, 'fac_call_108')}
                      </a>
                    </div>
                  </div>
                );
              })}

              {nearbyHospitals.map((h, idx) => {
                const hc = resolveHospitalCapacity(h, shareNowMs, lang);
                return (
                  <div key={h.id || idx} className="p-3 rounded-2xl bg-[#FFF9F5] border border-[#F0E5DD] space-y-2 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-8 h-8 rounded-xl bg-white border border-[#F0E5DD] text-[#E87532] flex items-center justify-center shrink-0">
                          <Building2 className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <div className="font-bold text-[#202124] break-words">{h.name}</div>
                          <div className="text-[11px] text-[#737373]">
                            {h.distance_km != null ? `${h.distance_km} km • ` : ''}
                            {t(lang, 'fac_icu')}: <b>{hc.bedsIcu}</b> / {t(lang, 'fac_trauma')}: <b>{hc.bedsTrauma}</b> / {t(lang, 'fac_general')}: <b>{hc.bedsGeneral}</b>
                          </div>
                        </div>
                      </div>
                      <span
                        className={`px-2.5 py-1 rounded-lg border text-[10px] font-extrabold shrink-0 ${
                          hc.isVerifiedLive
                            ? 'bg-emerald-100 text-emerald-900 border-emerald-300'
                            : 'bg-amber-100 text-amber-950 border-amber-400'
                        }`}
                      >
                        {hc.isDemo ? t(lang, 'fac_demo_badge') : hc.isExpired ? t(lang, 'fac_expired_badge') : hc.isVerifiedLive ? t(lang, 'fac_live_hmis') : t(lang, 'fac_unknown')}
                      </span>
                    </div>
                    <div className="text-[10px] text-[#737373] pl-10 space-y-0.5">
                      <div>{t(lang, 'fac_source')}: <b>{hc.sourceLabel}</b></div>
                      <div>{t(lang, 'fac_last_updated')}: <b>{hc.lastUpdatedLabel}</b></div>
                      <div>{t(lang, 'fac_call_to_confirm')}</div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 pl-10">
                      {hc.phone.showCallButton ? (
                        <a
                          href={`tel:${hc.phone.number}`}
                          className="px-2.5 py-1 rounded-lg bg-white border border-[#F0E5DD] text-[#202124] font-bold text-[11px] inline-flex items-center gap-1"
                        >
                          <PhoneCall className="w-3 h-3 text-[#E87532]" /> {t(lang, 'fac_call_facility')} {hc.phone.number}
                        </a>
                      ) : (
                        <span className="px-2 py-0.5 rounded bg-white border border-amber-200 text-amber-900 text-[10px] font-semibold">
                          {hc.phone.hasNumber ? `${hc.phone.number} (${t(lang, 'fac_phone_unverified')})` : t(lang, 'fac_phone_unverified')}
                        </span>
                      )}
                      <a href="tel:112" className="px-2.5 py-1 rounded-lg bg-red-600 text-white font-bold text-[11px]">
                        {t(lang, 'fac_call_112')}
                      </a>
                      <a href="tel:108" className="px-2.5 py-1 rounded-lg bg-white border border-red-200 text-red-700 font-bold text-[11px]">
                        {t(lang, 'fac_call_108')}
                      </a>
                      {h.lat != null && h.lon != null && (
                        <a
                          href={`https://www.openstreetmap.org/directions?to=${h.lat},${h.lon}`}
                          target="_blank"
                          rel="noreferrer"
                          className="px-2.5 py-1 rounded-lg bg-[#FCE9DD] text-[#9A3412] font-bold text-[11px]"
                        >
                          {t(lang, 'fac_directions')}
                        </a>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Family Location Sharing & Voice Alerts (Hindi / English) */}
        <div className="p-3.5 rounded-2xl bg-[#FFF9F5] border border-[#F0E5DD] space-y-3 text-xs">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="font-bold text-[#202124] flex items-center gap-1.5">
              <Share2 className="w-4 h-4 text-[#E87532]" /> {t(lang, 'share_title')}
              {operatingMode !== 'live' && (
                <span className="px-1.5 py-0.5 rounded bg-amber-100 border border-amber-300 text-amber-900 text-[9px] font-bold uppercase">
                  DEMO
                </span>
              )}
            </span>
            <select
              value={shareDurationMin}
              disabled={Boolean(activeTrip?.shareId)}
              onChange={(e) => setShareDurationMin(Number(e.target.value))}
              className="bg-white border border-[#F0E5DD] rounded-lg px-2 py-0.5 text-[11px] font-semibold disabled:opacity-60"
            >
              <option value={15}>15 min</option>
              <option value={30}>30 min</option>
              <option value={60}>1 hour</option>
              <option value={120}>2 hours</option>
              <option value={0} disabled={!isNavigating}>Until journey ends (max 4h)</option>
            </select>
          </div>

          {operatingMode !== 'live' && (
            <div role="note" className="p-2 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-900 font-semibold">
              {t(lang, 'share_demo_notice')}
            </div>
          )}

          {!activeTrip?.shareId && (
            <label className="flex items-start gap-2 text-[11px] text-[#202124] cursor-pointer">
              <input
                type="checkbox"
                checked={shareConsent}
                onChange={(e) => setShareConsent(e.target.checked)}
                className="accent-[#F28C45] mt-0.5 shrink-0"
              />
              <span>{t(lang, 'share_consent_label')}</span>
            </label>
          )}

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={async () => {
                const fix = await currentFix();
                if (!fix) return;
                const pos = [fix.longitude, fix.latitude];
                const text = `RakshaPath Location (${new Date().toLocaleTimeString()}): ${pos[1].toFixed(5)}, ${pos[0].toFixed(5)}`;
                if (navigator.share) {
                  try {
                    await navigator.share({ title: 'RakshaPath Location', text });
                    setShareHasError(false);
                    setShareStatusMsg(t(lang, 'share_once_sheet_opened'));
                    return;
                  } catch (error) {
                    if (error.name === 'AbortError') return;
                  }
                }
                try {
                  await navigator.clipboard.writeText(text);
                  setShareHasError(false);
                  setShareStatusMsg(t(lang, 'share_once_copied'));
                } catch {
                  setShareHasError(true);
                  setShareStatusMsg(t(lang, 'share_once_copy_failed'));
                }
              }}
              className="px-3 py-1.5 rounded-xl bg-white border border-[#F0E5DD] font-bold text-[11px]"
            >
              {t(lang, 'share_once_btn')}
            </button>

            {link && activeTrip?.shareId && (
              <input
                aria-label="Private sharing link"
                readOnly
                onFocus={(e) => e.target.select()}
                value={link}
                className="w-full px-2 py-1 rounded-lg bg-white border border-[#F0E5DD] font-mono text-[11px]"
              />
            )}

            {!activeTrip?.shareId ? (
              <button
                type="button"
                disabled={!shareConsent}
                onClick={async () => {
                  if (!shareConsent) {
                    setShareStatusMsg(t(lang, 'share_consent_required'));
                    return;
                  }
                  const fix = await currentFix();
                  if (!fix) return;
                  const pos = [fix.longitude, fix.latitude];
                  try {
                    const res = await api.createFamilyShare({
                      lat: pos[1],
                      lon: pos[0],
                      accuracy_m: fix.accuracy,
                      duration_minutes: shareDurationMin || 240,
                    });
                    if (!res?.share_id) throw new Error('Share unavailable');
                    const expiresMs =
                      Date.parse(res.share?.expires_at || res.expires_at) ||
                      Date.now() + (shareDurationMin || 240) * 60000;
                    onUpdateTripShare(res.share_id, expiresMs);
                    setShareNowMs(Date.now());
                    setShareHasError(false);
                    const url = buildFamilyShareUrl(window.location.origin, res.share_id);
                    setLink(url);
                    try {
                      await navigator.clipboard.writeText(url);
                      setShareStatusMsg(t(lang, 'share_link_copied'));
                    } catch {
                      setShareStatusMsg(t(lang, 'share_link_copy_manual'));
                    }
                  } catch (err) {
                    const kind = classifyShareError(err, {
                      isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
                    });
                    setShareHasError(true);
                    setShareStatusMsg(
                      kind === 'offline'
                        ? t(lang, 'share_err_offline')
                        : kind === 'timeout'
                        ? t(lang, 'share_err_timeout')
                        : t(lang, 'share_err_server')
                    );
                  }
                }}
                className="px-3 py-1.5 rounded-xl raksha-btn-primary font-bold text-[11px] disabled:opacity-40"
              >
                {t(lang, 'share_live_btn')}
              </button>
            ) : (
              <button
                type="button"
                onClick={async () => {
                  const res = await onEndTrip(true);
                  if (res && res.ok === false) {
                    setShareHasError(true);
                    setShareStatusMsg(res.error || t(lang, 'share_stop_failed'));
                  } else {
                    setShareHasError(false);
                    setShareConsent(false);
                    setLink('');
                    setShareStatusMsg(t(lang, 'share_stopped_confirmed'));
                  }
                }}
                className="px-3 py-1.5 rounded-xl bg-red-600 text-white font-bold text-[11px]"
              >
                {activeTrip.revokeError ? t(lang, 'share_retry_stop_btn') : t(lang, 'share_stop_btn')}
              </button>
            )}
          </div>

          {!activeTrip?.shareId && !shareConsent && (
            <div className="text-[10px] text-[#737373]">{t(lang, 'share_consent_required')}</div>
          )}

          {activeTrip?.shareId && (
            <div className="p-2.5 rounded-xl bg-white border border-[#F0E5DD] space-y-1 text-[11px]">
              {activeTrip.expires && (
                <div className="text-[#202124]">
                  <b>{t(lang, 'share_expires_at')}:</b> {new Date(activeTrip.expires).toLocaleString()} ({formatRemainingTime(activeTrip.expires, shareNowMs, lang)})
                </div>
              )}
              <div className={shareLastSentAt ? 'text-emerald-700 font-semibold' : 'text-amber-800 font-semibold'}>
                {shareLastSentAt
                  ? `${t(lang, 'share_last_sent')}: ${new Date(shareLastSentAt).toLocaleTimeString()}`
                  : t(lang, 'share_not_sent_yet')}
              </div>
              {(activeTrip.revokeError || shareWarning) && (
                <div role="alert" className="text-red-700 font-semibold">
                  {activeTrip.revokeError || shareWarning}
                </div>
              )}
            </div>
          )}

          {shareStatusMsg && (
            <div
              role={shareHasError ? 'alert' : 'status'}
              className={`text-[11px] ${shareHasError ? 'text-red-700 font-semibold' : 'text-[#737373]'}`}
            >
              {shareStatusMsg}
            </div>
          )}

          {(shareHasError || activeTrip?.revokeError || shareWarning) && (
            <a
              href="tel:112"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-red-600 text-white font-bold text-[11px]"
            >
              <PhoneCall className="w-3.5 h-3.5" />
              <span>{t(lang, 'share_call_112')}</span>
            </a>
          )}

          <div className="pt-2 border-t border-[#F0E5DD] space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-[#202124]">
                {t(lang, 'voice_alerts')} ({lang === 'hi' ? 'हिन्दी / Hindi' : 'English'})
              </span>
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  onClick={() => {
                    const next = !voiceMuted;
                    setVoiceMuted(next);
                    if (next) stopVoiceAlert();
                  }}
                  className="px-2.5 py-1 rounded-lg bg-white border border-[#F0E5DD] font-bold text-[11px] inline-flex items-center gap-1"
                >
                  {voiceMuted ? <VolumeX className="w-3.5 h-3.5 text-red-600" /> : <Volume2 className="w-3.5 h-3.5 text-emerald-700" />}
                  <span>{voiceMuted ? t(lang, 'voice_muted') : t(lang, 'voice_on')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const sample =
                      segments[navStepIdx]
                        ? buildTurnInstruction(segments[navStepIdx], lang, distToNextTurnM)
                        : lang === 'hi'
                        ? 'आगे सड़क बंदी की जाँच करें। सावधानी से चलें।'
                        : 'Check ahead for road closures and proceed with caution.';
                    emitVoiceText(sample, { force: true });
                  }}
                  className="px-2.5 py-1 rounded-lg bg-white border border-[#F0E5DD] text-[#202124] font-bold text-[11px]"
                >
                  {t(lang, 'voice_test')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const fallbackText =
                      voiceText ||
                      (segments[navStepIdx] ? buildTurnInstruction(segments[navStepIdx], lang, distToNextTurnM) : '');
                    const res = repeatLastVoiceAlert(voiceMuted);
                    if (res.text) setLastVoiceText(res.text);
                    if (!res.spoken && res.reason === 'No previous voice instruction.' && fallbackText) {
                      emitVoiceText(fallbackText, { force: true });
                    } else if (!res.spoken && res.reason) {
                      setVoiceNotice(res.reason);
                    }
                  }}
                  className="px-2.5 py-1 rounded-lg bg-[#FCE9DD] text-[#9A3412] font-bold text-[11px]"
                >
                  {t(lang, 'voice_repeat')}
                </button>
              </div>
            </div>
            {voiceNotice && (
              <div role="status" className="p-2 rounded-xl bg-amber-50 border border-amber-300 text-[11px] text-amber-950 font-medium">
                {voiceNotice}
              </div>
            )}
            {lastVoiceText && (
              <div className="p-2 rounded-xl bg-white border border-[#F0E5DD] text-[11px] text-[#202124]">
                <span className="font-bold text-[#E87532] mr-1">
                  {lang === 'hi' ? 'अलर्ट टेक्स्ट:' : 'Alert text:'}
                </span>
                {lastVoiceText}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

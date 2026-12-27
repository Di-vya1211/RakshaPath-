/**
 * Pure, testable navigation geometry & rerouting helpers for RakshaPath.
 * Coordinate convention matches GeoJSON / MapLibre / OSRM: [lon, lat].
 */
import { haversineKm } from './reportUtils.js';

function isValidCoord(c) {
  return (
    Array.isArray(c) &&
    c.length >= 2 &&
    Number.isFinite(Number(c[0])) &&
    Number.isFinite(Number(c[1])) &&
    Math.abs(Number(c[0])) <= 180 &&
    Math.abs(Number(c[1])) <= 90
  );
}

/**
 * Projects point [lon, lat] onto segment A->B using local equirectangular approximation.
 * Accurate for local/city distances (<50 km).
 */
export function projectPointToSegment(point, a, b) {
  const [px, py] = [Number(point[0]), Number(point[1])];
  const [ax, ay] = [Number(a[0]), Number(a[1])];
  const [bx, by] = [Number(b[0]), Number(b[1])];
  const midLatRad = (((ay + by) / 2) * Math.PI) / 180;
  const cosLat = Math.max(0.01, Math.cos(midLatRad));

  const dx = (bx - ax) * cosLat;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  let t = 0;
  if (lenSq > 0) {
    t = ((px - ax) * cosLat * dx + (py - ay) * dy) / lenSq;
    t = Math.max(0, Math.min(1, t));
  }
  const nearLon = ax + (bx - ax) * t;
  const nearLat = ay + (by - ay) * t;
  const distanceKm = haversineKm(py, px, nearLat, nearLon);
  return { t, nearestPoint: [nearLon, nearLat], distanceKm };
}

/**
 * Finds nearest point on a GeoJSON LineString coordinates array and cumulative distance along it.
 */
export function nearestPointOnPolyline(point, coords) {
  if (!isValidCoord(point) || !Array.isArray(coords) || coords.length < 2) {
    return null;
  }
  let best = {
    distanceKm: Infinity,
    segmentIndex: 0,
    nearestPoint: coords[0],
    alongKm: 0,
  };
  let cumulativeKm = 0;

  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1];
    const b = coords[i];
    if (!isValidCoord(a) || !isValidCoord(b)) continue;
    const segLenKm = haversineKm(Number(a[1]), Number(a[0]), Number(b[1]), Number(b[0]));
    const proj = projectPointToSegment(point, a, b);
    if (proj.distanceKm < best.distanceKm) {
      best = {
        distanceKm: proj.distanceKm,
        segmentIndex: i - 1,
        nearestPoint: proj.nearestPoint,
        alongKm: cumulativeKm + segLenKm * proj.t,
      };
    }
    cumulativeKm += segLenKm;
  }

  if (!Number.isFinite(best.distanceKm)) return null;
  return { ...best, totalKm: cumulativeKm };
}

/**
 * Computes whether a GPS fix is off the active route with accuracy-aware threshold
 * and consecutive-sample hysteresis to avoid false reroutes from GPS jitter.
 */
export function computeOffRouteStatus({
  gpsLonLat,
  routeCoords,
  accuracyM = 20,
  consecutiveCount = 0,
  minThresholdM = 75,
  maxThresholdM = 200,
  requiredConsecutive = 2,
} = {}) {
  const nearest = nearestPointOnPolyline(gpsLonLat, routeCoords);
  if (!nearest) {
    return {
      isOffRoute: false,
      distanceM: null,
      thresholdM: minThresholdM,
      consecutiveCount: 0,
      shouldTriggerReroute: false,
      nearestPoint: null,
    };
  }
  const safeAcc = accuracyM != null && Number.isFinite(Number(accuracyM)) ? Number(accuracyM) : 20;
  // Ignore wildly inaccurate fixes (>250m) for auto-rerouting to prevent false loops
  if (safeAcc > 250) {
    return {
      isOffRoute: false,
      distanceM: Math.round(nearest.distanceKm * 1000),
      thresholdM: maxThresholdM,
      consecutiveCount: 0,
      shouldTriggerReroute: false,
      nearestPoint: nearest.nearestPoint,
      ignoredLowAccuracy: true,
    };
  }
  const thresholdM = Math.max(minThresholdM, Math.min(maxThresholdM, Math.round(60 + safeAcc)));
  const distanceM = Math.round(nearest.distanceKm * 1000);
  const isOffRoute = distanceM > thresholdM;
  const nextCount = isOffRoute ? consecutiveCount + 1 : 0;

  return {
    isOffRoute,
    distanceM,
    thresholdM,
    consecutiveCount: nextCount,
    shouldTriggerReroute: nextCount >= requiredConsecutive,
    nearestPoint: nearest.nearestPoint,
    alongKm: nearest.alongKm,
    totalKm: nearest.totalKm,
  };
}

/**
 * Advances active turn-by-turn step index based on live GPS progress along segments.
 * Uses segment `location` ([lon, lat]) when available (OSRM), or cumulative segment distances.
 */
export function computeCurrentStepIndex({
  gpsLonLat,
  segments = [],
  routeCoords = [],
  prevIdx = 0,
  arrivalRadiusM = 55,
} = {}) {
  if (!Array.isArray(segments) || segments.length === 0) {
    return { stepIdx: 0, distanceToNextTurnM: null, hasArrived: false };
  }
  if (!isValidCoord(gpsLonLat)) {
    return {
      stepIdx: Math.max(0, Math.min(prevIdx, segments.length - 1)),
      distanceToNextTurnM: null,
      hasArrived: false,
    };
  }

  // Check arrival at final destination point on polyline
  const destPoint = Array.isArray(routeCoords) && routeCoords.length > 0 ? routeCoords[routeCoords.length - 1] : null;
  if (isValidCoord(destPoint)) {
    const destDistM = Math.round(
      haversineKm(Number(gpsLonLat[1]), Number(gpsLonLat[0]), Number(destPoint[1]), Number(destPoint[0])) * 1000
    );
    if (destDistM <= arrivalRadiusM) {
      return {
        stepIdx: segments.length - 1,
        distanceToNextTurnM: destDistM,
        hasArrived: true,
      };
    }
  }

  const nearest = nearestPointOnPolyline(gpsLonLat, routeCoords);
  if (!nearest) {
    return {
      stepIdx: Math.max(0, Math.min(prevIdx, segments.length - 1)),
      distanceToNextTurnM: null,
      hasArrived: false,
    };
  }

  // Compute cumulative distance per segment
  let cumKm = 0;
  let stepIdx = Math.max(0, Math.min(prevIdx, segments.length - 1));
  let distanceToNextTurnM = null;

  for (let i = 0; i < segments.length; i++) {
    const segLenKm = Math.max(0, Number(segments[i]?.distance_km || 0));
    const segEndKm = cumKm + segLenKm;
    if (nearest.alongKm <= segEndKm || i === segments.length - 1) {
      // Only move forward unless user jumped far backwards
      stepIdx = i;
      distanceToNextTurnM = Math.max(0, Math.round((segEndKm - nearest.alongKm) * 1000));
      break;
    }
    cumKm = segEndKm;
  }

  return { stepIdx, distanceToNextTurnM, hasArrived: false };
}

/**
 * Determines whether a hazard/incident record represents a road closure.
 */
export function isRoadClosureRecord(item) {
  if (!item) return false;
  if (item.is_blocked || item.official_closure || item.is_blocked_by_report) return true;
  const hType = String(item.hazard_type || item.incident_type || '').toLowerCase();
  if (['road_closed', 'road_closure', 'closure', 'bridge_collapse', 'collapsed_bridge'].includes(hType)) {
    return true;
  }
  const risk = String(item.risk_category || '').toUpperCase();
  if (risk === 'RED') return true;
  const text = `${item.title || ''} ${item.description || ''}`.toLowerCase();
  return text.includes('road closed') || text.includes('closed road') || text.includes('blocked road');
}

/**
 * Matches road closures / severe blockers near a route polyline and computes distance ahead.
 */
export function matchClosuresToRoute(closures = [], routeCoords = [], maxDistKm = 0.25, gpsLonLat = null) {
  if (!Array.isArray(closures) || !Array.isArray(routeCoords) || routeCoords.length < 2) {
    return [];
  }
  const userProj = isValidCoord(gpsLonLat) ? nearestPointOnPolyline(gpsLonLat, routeCoords) : null;
  const userAlongKm = userProj ? userProj.alongKm : 0;

  const matched = [];
  const seen = new Set();

  for (const item of closures) {
    const pt = [Number(item?.lon), Number(item?.lat)];
    if (!isValidCoord(pt)) continue;
    const status = String(item?.status || '').toLowerCase();
    if (['resolved', 'dismissed', 'cancelled', 'cleared'].includes(status) || item?.resolved_at) continue;
    const id = item.id || item.alert_id || `${pt[0].toFixed(4)}:${pt[1].toFixed(4)}:${item.title || ''}`;
    if (seen.has(id)) continue;

    const proj = nearestPointOnPolyline(pt, routeCoords);
    if (!proj || proj.distanceKm > maxDistKm) continue;

    seen.add(id);
    const aheadKm = Math.round((proj.alongKm - userAlongKm) * 10) / 10;
    const isBlocking = isRoadClosureRecord(item);

    matched.push({
      ...item,
      id,
      distanceFromRouteKm: Math.round(proj.distanceKm * 100) / 100,
      distanceAlongRouteKm: Math.round(proj.alongKm * 10) / 10,
      distanceAheadKm: Math.max(0, aheadKm),
      isAhead: aheadKm >= -0.05,
      isBlocking,
    });
  }

  return matched.sort((a, b) => a.distanceAheadKm - b.distanceAheadKm);
}

/**
 * Scores and ranks candidate route objects so routes avoiding road closures come first.
 * Each candidate must have { coordinates, total_distance_km, is_fully_passable }.
 */
export function scoreAndRankAlternatives(routes = [], closures = [], maxDistKm = 0.25) {
  if (!Array.isArray(routes) || routes.length === 0) return [];
  const blockingList = (Array.isArray(closures) ? closures : []).filter((c) => isRoadClosureRecord(c));

  return routes
    .map((route, originalIdx) => {
      const matched = matchClosuresToRoute(blockingList, route?.coordinates || [], maxDistKm);
      const blockingCount = matched.filter((m) => m.isBlocking).length;
      const demoBlockingCount = matched.filter((m) => m.isBlocking && m.is_demo).length;
      const liveBlockingCount = blockingCount - demoBlockingCount;
      const passable = route?.is_fully_passable !== false && liveBlockingCount === 0;
      const distKm = Number(route?.total_distance_km || 0);
      // Strongly prefer fewer live closures, then fewer demo closures, then shorter distance
      const rankScore = liveBlockingCount * 10000 + demoBlockingCount * 1000 + (route?.is_fully_passable === false ? 50000 : 0) + distKm;

      return {
        ...route,
        originalIdx,
        matchedClosures: matched,
        blockingClosureCount: blockingCount,
        liveBlockingCount,
        demoBlockingCount,
        hasClosureConflict: blockingCount > 0,
        isEffectivelyPassable: passable && demoBlockingCount === 0,
        rankScore,
      };
    })
    .sort((a, b) => a.rankScore - b.rankScore);
}

/**
 * Cooldown-guarded decision helper for automatic rerouting.
 */
export function shouldAutoReroute({
  shouldTriggerOffRoute = false,
  blockingClosures = [],
  lastRerouteAt = 0,
  nowMs = Date.now(),
  cooldownMs = 25000,
} = {}) {
  if (nowMs - lastRerouteAt < cooldownMs) {
    return { reroute: false, reason: 'cooldown' };
  }
  const hasLiveClosureAhead = (blockingClosures || []).some(
    (c) => c.isBlocking && !c.is_demo && c.isAhead !== false
  );
  if (hasLiveClosureAhead) {
    return { reroute: true, reason: 'road_closure' };
  }
  if (shouldTriggerOffRoute) {
    return { reroute: true, reason: 'off_route' };
  }
  return { reroute: false, reason: null };
}

/**
 * Safety check: returns true if all available routes are closed/blocked.
 */
export function isAllRoutesClosed(routeData, rankedCandidates = []) {
  if (routeData?.both_routes_closed === true) return true;
  if (routeData?.reason === 'both_routes_closed') return true;
  if (Array.isArray(rankedCandidates) && rankedCandidates.length > 0) {
    return rankedCandidates.every(
      (c) => c.is_fully_passable === false || c.liveBlockingCount > 0
    );
  }
  if (routeData?.safe_corridor?.is_fully_passable === false) {
    const alt = routeData?.shortest_naive;
    if (!alt || alt.is_fully_passable === false) return true;
  }
  return false;
}

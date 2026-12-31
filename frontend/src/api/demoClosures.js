/**
 * Clearly labelled DEMO Road Closures helper for RakshaPath.
 * IMPORTANT:
 * - Always OFF by default in the UI.
 * - NEVER enabled in live operating mode.
 * - NEVER mixed into real incidents, journeyAlerts.js, or backend submissions.
 */

export const DEMO_CLOSURE_BADGE = 'DEMO';

/**
 * Generates one clearly labelled DEMO closure anchored along the active route polyline
 * so users/evaluators can preview road closure alerts and alternative switching offline.
 */
export function buildDemoClosuresForRoute(routeCoords = [], { operatingMode = 'hybrid', enabled = false } = {}) {
  if (!enabled || operatingMode === 'live') return [];
  if (!Array.isArray(routeCoords) || routeCoords.length < 2) return [];

  const midIdx = Math.max(1, Math.min(routeCoords.length - 1, Math.floor(routeCoords.length * 0.45)));
  const pt = routeCoords[midIdx];
  if (!Array.isArray(pt) || pt.length < 2 || !Number.isFinite(Number(pt[0])) || !Number.isFinite(Number(pt[1]))) {
    return [];
  }

  return [
    {
      id: 'DEMO-CLOSURE-MID',
      title: 'DEMO: Simulated Road Closure (Underpass Flooded)',
      affected_road: 'Sample corridor midpoint',
      hazard_type: 'road_closed',
      incident_type: 'road_closed',
      risk_category: 'RED',
      severity: 'Critical',
      lat: Number(pt[1]),
      lon: Number(pt[0]),
      is_demo: true,
      is_synthetic: true,
      is_blocked: true,
      source_name: 'DEMO (not real data)',
      verification_status: 'DEMO',
      description: 'Simulated closure enabled for testing only. This is NOT a real traffic or flood closure.',
      recommended_action: 'Use Switch to Alternative or turn off DEMO closure preview.',
      observed_at: new Date().toISOString(),
    },
  ];
}

/**
 * Strictly separates real/reported closure records from DEMO records.
 */
export function partitionClosuresByOrigin(records = []) {
  const real = [];
  const demo = [];
  for (const r of Array.isArray(records) ? records : []) {
    if (!r) continue;
    if (r.is_demo || r.is_synthetic || String(r.verification_status || '').toUpperCase() === 'DEMO') {
      demo.push(r);
    } else {
      real.push(r);
    }
  }
  return { real, demo };
}

/**
 * Formats distance ahead cleanly for mobile cards and voice prompts.
 */
export function formatDistanceAhead(distanceKm) {
  const km = Number(distanceKm);
  if (!Number.isFinite(km) || km < 0) return '';
  if (km < 1) return `${Math.round(km * 1000)} m ahead`;
  return `${km.toFixed(1)} km ahead`;
}

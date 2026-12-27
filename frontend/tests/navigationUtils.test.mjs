import test from 'node:test';
import assert from 'node:assert/strict';
import {
  nearestPointOnPolyline,
  computeOffRouteStatus,
  computeCurrentStepIndex,
  isRoadClosureRecord,
  matchClosuresToRoute,
  scoreAndRankAlternatives,
  shouldAutoReroute,
  isAllRoutesClosed,
} from '../src/api/navigationUtils.js';

const LINE = [
  [80.94, 26.84],
  [80.95, 26.84],
  [80.96, 26.84],
];

test('nearestPointOnPolyline computes accurate projection and distance along route', () => {
  const near = nearestPointOnPolyline([80.945, 26.84], LINE);
  assert.ok(near);
  assert.ok(near.distanceKm < 0.01);
  assert.equal(near.segmentIndex, 0);
  assert.ok(near.alongKm > 0.4 && near.alongKm < 0.6);
  assert.ok(near.totalKm > 1.8 && near.totalKm < 2.2);
});

test('computeOffRouteStatus uses accuracy-aware threshold and hysteresis', () => {
  // ~220m north of route
  const offPoint = [80.95, 26.842];
  const first = computeOffRouteStatus({
    gpsLonLat: offPoint,
    routeCoords: LINE,
    accuracyM: 15,
    consecutiveCount: 0,
  });
  assert.equal(first.isOffRoute, true);
  assert.equal(first.consecutiveCount, 1);
  assert.equal(first.shouldTriggerReroute, false);

  const second = computeOffRouteStatus({
    gpsLonLat: offPoint,
    routeCoords: LINE,
    accuracyM: 15,
    consecutiveCount: first.consecutiveCount,
  });
  assert.equal(second.shouldTriggerReroute, true);

  // Wildly inaccurate fix should be ignored
  const noisy = computeOffRouteStatus({
    gpsLonLat: offPoint,
    routeCoords: LINE,
    accuracyM: 400,
    consecutiveCount: 1,
  });
  assert.equal(noisy.shouldTriggerReroute, false);
  assert.equal(noisy.ignoredLowAccuracy, true);
});

test('computeCurrentStepIndex advances along segments and detects arrival', () => {
  const segs = [
    { road_name: 'Step 1', distance_km: 1.0 },
    { road_name: 'Step 2', distance_km: 1.0 },
  ];
  const mid = computeCurrentStepIndex({
    gpsLonLat: [80.952, 26.84],
    segments: segs,
    routeCoords: LINE,
    prevIdx: 0,
  });
  assert.equal(mid.stepIdx, 1);
  assert.equal(mid.hasArrived, false);

  const arrived = computeCurrentStepIndex({
    gpsLonLat: [80.96, 26.84],
    segments: segs,
    routeCoords: LINE,
    prevIdx: 1,
  });
  assert.equal(arrived.hasArrived, true);
});

test('matchClosuresToRoute detects closures ahead and ranks unblocked alternatives higher', () => {
  const closures = [
    {
      id: 'C-1',
      title: 'Bridge Closed',
      hazard_type: 'road_closed',
      risk_category: 'RED',
      lat: 26.84,
      lon: 80.95,
    },
    {
      id: 'C-FAR',
      title: 'Far Closure',
      hazard_type: 'road_closed',
      lat: 26.90,
      lon: 80.95,
    },
  ];
  assert.equal(isRoadClosureRecord(closures[0]), true);
  const matched = matchClosuresToRoute(closures, LINE, 0.25, [80.94, 26.84]);
  assert.equal(matched.length, 1);
  assert.equal(matched[0].id, 'C-1');
  assert.ok(matched[0].distanceAheadKm > 0.8);

  const clearLine = [
    [80.94, 26.84],
    [80.95, 26.85],
    [80.96, 26.84],
  ];
  const ranked = scoreAndRankAlternatives(
    [
      { label: 'Primary (closed)', coordinates: LINE, total_distance_km: 2.0, is_fully_passable: true },
      { label: 'Safe Detour', coordinates: clearLine, total_distance_km: 2.9, is_fully_passable: true },
    ],
    closures
  );
  assert.equal(ranked[0].label, 'Safe Detour');
  assert.equal(ranked[1].blockingClosureCount, 1);
});

test('shouldAutoReroute enforces cooldown and isAllRoutesClosed catches fully closed routes', () => {
  assert.equal(
    shouldAutoReroute({
      shouldTriggerOffRoute: true,
      lastRerouteAt: 1000,
      nowMs: 5000,
      cooldownMs: 25000,
    }).reroute,
    false
  );
  assert.equal(
    shouldAutoReroute({
      shouldTriggerOffRoute: false,
      blockingClosures: [{ isBlocking: true, is_demo: false, isAhead: true }],
      lastRerouteAt: 0,
      nowMs: 30000,
      cooldownMs: 25000,
    }).reason,
    'road_closure'
  );
  assert.equal(isAllRoutesClosed({ both_routes_closed: true }), true);
  assert.equal(
    isAllRoutesClosed({}, [{ is_fully_passable: false, liveBlockingCount: 1 }]),
    true
  );
  assert.equal(
    isAllRoutesClosed({}, [{ is_fully_passable: true, liveBlockingCount: 0 }]),
    false
  );
});

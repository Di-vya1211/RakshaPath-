import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDemoClosuresForRoute,
  partitionClosuresByOrigin,
  formatDistanceAhead,
} from '../src/api/demoClosures.js';

const SAMPLE_ROUTE = [
  [80.94, 26.84],
  [80.95, 26.84],
  [80.96, 26.84],
  [80.97, 26.84],
];

test('demo closures are off by default and blocked in live mode', () => {
  assert.deepEqual(buildDemoClosuresForRoute(SAMPLE_ROUTE), []);
  assert.deepEqual(
    buildDemoClosuresForRoute(SAMPLE_ROUTE, { operatingMode: 'live', enabled: true }),
    []
  );
  const demo = buildDemoClosuresForRoute(SAMPLE_ROUTE, { operatingMode: 'hybrid', enabled: true });
  assert.equal(demo.length, 1);
  assert.equal(demo[0].is_demo, true);
  assert.equal(demo[0].is_blocked, true);
  assert.match(demo[0].title, /^DEMO:/);
  assert.equal(demo[0].verification_status, 'DEMO');
});

test('partitionClosuresByOrigin never mixes demo and real records', () => {
  const { real, demo } = partitionClosuresByOrigin([
    { id: 'R1', title: 'Reported tree fall', lat: 26.84, lon: 80.95 },
    { id: 'D1', title: 'DEMO: Simulated closure', is_demo: true, lat: 26.84, lon: 80.96 },
  ]);
  assert.equal(real.length, 1);
  assert.equal(real[0].id, 'R1');
  assert.equal(demo.length, 1);
  assert.equal(demo[0].id, 'D1');
});

test('formatDistanceAhead formats meters and kilometers', () => {
  assert.equal(formatDistanceAhead(0.45), '450 m ahead');
  assert.equal(formatDistanceAhead(2.34), '2.3 km ahead');
});

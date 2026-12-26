import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NETWORK_NODES, CITY_PRESETS } from '../src/api/embeddedEngine.js';
import { point, connects, endpointsOnly } from '../src/api/routePoints.js';
for(const city of CITY_PRESETS) test(city.name+' defaults are valid and distinct',()=>{
 const [a,b]=[city.defaultOrigin,city.defaultDest].map(k=>NETWORK_NODES[k]);
 assert.ok(a && b && a!==b);
 const start=point([a.lon,a.lat]),end=point([b.lon,b.lat]);
 assert.ok(start && end);
 assert.ok(connects([start,end],start,end));
 assert.ok(!endpointsOnly(start,end).safe_corridor);
});
test('GPS and facility coordinates are validated and unrelated geometry rejected',()=>{
 const a=point(['83.012','25.31']),b=point([72.842,18.995]);
 assert.deepEqual(a,[83.012,25.31]);
 assert.equal(point([null,18]),null);
 assert.equal(point([78,'']),null);
 assert.equal(point([100,98]),null);
 assert.equal(connects([[78,27],b],a,b),false);
 assert.ok(endpointsOnly(a,b).straight_line_km>1000);
});

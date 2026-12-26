import assert from 'node:assert/strict';
import test from 'node:test';
import { alertArea,matchJourney } from '../src/api/journeyAlerts.js';
const agra=[78.005,27.182], delhi=[77.21,28.5672], end=[77.212,28.528];
const record={id:'a',lat:27.182,lon:78.005,region_id:'agra'};
const road={affected_corridor:'Chhipitola - Raja Mandi Road'};
const source={area:alertArea(agra),forecast:{region_id:'agra',alerts:[road]},reports:[record]};
const run=(a,b,groups,source='osrm')=>matchJourney(groups,{source,safe_corridor:{coordinates:[a,b]}},a,b);
test('Delhi never inherits unrelated Agra incidents or regional predictions',()=>{
  assert.equal(alertArea(delhi).id,'delhi');
  assert.equal(alertArea(agra).id,'agra');
  assert.equal(alertArea([0,0]),null);
  assert.deepEqual(run(delhi,end,[source]),{incidents:[],alerts:[]});
});
test('multi-city trip keeps nearby Agra reports only when the route reaches them',()=>{
  assert.equal(run(agra,delhi,[source]).incidents.length,1);
  assert.equal(run(agra,delhi,[source]).alerts.length,0);
  assert.equal(run(agra,delhi,[source],'estimated').incidents.length,0);
});
test('only nearby, non-simulated, non-expired matches are shown',()=>{
  const near={lat:28.55,lon:77.211};
  const group={area:alertArea(delhi),reports:[near,{...near,is_synthetic:true,id:1},{...near,expires_at:'2020-01-01',id:2},{...near,data_origin:'simulation',id:3},{...near,lon:77.30,id:4}],forecast:{region_id:'delhi',alerts:[{...near,affected_corridor:'Local test road'}]}};
  const result=run(delhi,end,[group]);
  assert.equal(result.incidents.length,1);
  assert.equal(result.alerts.length,1);
  group.forecast.data_sources_used=['Scenario Forecast'];
  assert.equal(run(delhi,end,[group]).alerts.length,0);
});

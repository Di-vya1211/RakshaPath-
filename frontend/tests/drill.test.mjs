import test from 'node:test';
import assert from 'node:assert/strict';
import {act,startDrill,units,hazards} from '../src/api/drill.js';
for(const track of ['general','bus','fleet'])test('connected exercise '+track,()=>{
 let d=startDrill();
 function run(role,action,params={}){d=act(d,role,{action,id:104,note:'Observed',...params});}
 run('citizen','Report',{site:2,kind:hazards[0],track});
 assert.throws(()=>run('dispatcher','Dispatch verified'));
 run('field_crew','Assigned',{unit:units[1]});
 for(const step of ['Accepted','Arrived','Field verified'])run('field_crew',step);
 assert.throws(()=>run('commander','Approved'));
 run('dispatcher','Dispatch verified');
 if(track==='fleet'){
  run('commander','Safety review');run('safety_officer','Safety cleared');run('fleet_manager','Approved');
 }else if(track==='bus'){
  run('commander','Diversion requested');run('transport_officer','Proposed');run('district_officer','Authorized');run('depot_manager','Diverted');
 }else run('commander','Approved');
 run('field_crew',track==='bus'?'Reopen service':'Work completed');
 run(track==='bus'?'gov_admin':track==='fleet'?'company_admin':'district_officer','Resolved');
 assert.equal(d.cases[0].status,'Resolved');
});

test('both busy sample crews leave the citizen inspection available',async()=>{
 const {addObservation}=await import('../src/api/drill.js');
 let d=startDrill();
 d.cases[0].status='Arrived';
 Object.assign(d.cases[1],{status:'Arrived',unit:units[1]});
 const id='FREP-12345678';
 d=addObservation(d,{id,pin:[27.6,78.1],kind:'Damaged Bridge'});
 for(const action of ['Assigned','Accepted','Arrived','Field verified']){
   d=act(d,'field_crew',{action,id,unit:'Inspection A',note:'Checked'});
 }
 d=act(d,'dispatcher',{id,action:'Dispatch verified',note:'Reviewed'});
 assert.equal(d.cases[0].status,'Dispatch verified');
 assert.equal(d.cases[1].status,'Arrived');
 assert.equal(d.cases[2].status,'Arrived');
});

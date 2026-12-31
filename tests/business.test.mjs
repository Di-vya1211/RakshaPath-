import test from 'node:test';
import assert from 'node:assert/strict';
import {workspace,assignedRole,matchRole} from '../server/workspaces.mjs';

function fixture(){
  const items=new Map();
  const db={
    read:async k=>structuredClone(items.get(k)),
    save:async(k,v,tag)=>{
      assert.equal(items.get(k)?.etag,tag);
      items.set(k,{value:structuredClone(v),etag:(tag||0)+1});
    },
    remove:async(k,tag)=>{assert.equal(items.get(k)?.etag,tag);items.delete(k);}
  };
  const person=id=>({id,name:id,loginRole:id,staffId:id.toUpperCase()});
  const run=(id,op,options={})=>workspace(person(id),{op,...options},db);
  return {run, match:(id,role,num)=>matchRole(person(id),db,role,num),asCitizen:id=>workspace({...person(id),loginRole:'citizen'},{op:'get'},db),role:id=>assignedRole(person(id),db)};
}
test('approval, scoped access and revocation',async()=>{
  const {run,role,match,asCitizen}=fixture();
  const {code}=await run('owner','create',{name:'Sample Fleet'});
  const pending=await run('driver','join',{code,role:'company_admin'});
  assert.equal(pending.state,'pending');
  assert(!pending.people&&!pending.reports&&!pending.code);
  await assert.rejects(run('driver','report'),{workspaceStatus:403});
  await assert.rejects(run('owner','assign',{member:'driver',role:'company_admin'}));
  await run('owner','assign',{member:'driver',role:'driver',vehicle:'B-5',checked:'yes',staffId:'DRIVER'});
  assert.equal(await role('driver'),'driver');
  assert.equal(await match('driver','driver','DRIVER'),true);
  assert.equal(await match('driver','commander','DRIVER'),false);
  assert.equal(await match('driver','driver','wrong'),false);
  assert.equal((await asCitizen('driver')).state,'relogin');
  await assert.rejects(run('driver','assign',{member:'driver',role:'fleet_manager'}));
  await run('owner','remove',{member:'driver'});
  assert.equal(await role('driver'),undefined);
  assert.equal((await run('driver','get')).state,'empty');
  await run('owner','close',{confirm:code});
  assert.equal((await run('owner','get')).state,'empty');
});
test('separate accounts, no bypass, staff records, stale state and private closure',async()=>{
 const {run}=fixture();
 const {code}=await run('owner','create',{name:'Team'});
 await run('other','create',{name:'Separate'});
 for(const role of ['citizen','field_crew','dispatcher','commander','district_officer','admin','driver']){
  await run(role,'join',{code});
  if(role!=='citizen')await assert.rejects(run('owner','assign',{member:role,role}));
  await run('owner','assign',{member:role,role,checked:'yes',staffId:role});
 }
 const payload={city:'agra',location:'Gate',kind:'Damaged Bridge',observationId:'FREP-12345678',pin:[27.59,78.04]};
 const row=(await run('citizen','report',payload)).reports[0];
 assert.equal(row.id,payload.observationId);
 assert.equal((await run('citizen','report',payload)).reports.length,1);
 assert.equal((await run('dispatcher','get')).reports.length,0);
 assert.deepEqual((await run('field_crew','get')).reports[0].pin,payload.pin);
 const review=(role,status,version,note='checked')=>run(role,'review',{status,version,note,report:row.id});
 await assert.rejects(review('owner','Resolved',0));
 await assert.rejects(review('commander','Approved',0));
 await assert.rejects(review('other','Assigned',0));
 await assert.rejects(review('citizen','Assigned',0));
 await review('field_crew','Assigned',0);
 await assert.rejects(review('field_crew','Accepted',0));
 await review('field_crew','Accepted',1);
 await review('field_crew','Arrived',2);
 await assert.rejects(review('field_crew','Field verified',3,''));
 await review('field_crew','Disputed',3);
 await assert.rejects(review('dispatcher','Dispatch verified',4));
 await review('dispatcher','Recheck',4);
 await review('field_crew','Field verified',5);
 const handed=(await run('dispatcher','get')).reports[0];
 assert.equal(handed.id,row.id);
 assert.equal(handed.history.at(-1).note,'checked');
 assert.equal((await run('commander','get')).reports.length,0);
 await review('dispatcher','Dispatch verified',6);
 await review('commander','Approved',7);
 await review('field_crew','Work completed',8);
 await assert.rejects(review('admin','Resolved',9));
 await review('district_officer','Resolved',9);
 for(const r of ['citizen','owner','field_crew','dispatcher','commander','district_officer','admin'])assert.equal((await run(r,'get')).reports[0].status,'Resolved');
 assert.equal((await run('driver','get')).reports.length,0);
});

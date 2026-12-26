// One private team document per pilot, with optimistic concurrency for all changes.
// A user's directory entry only locates a team. Membership is checked on every request.
import { randomBytes } from 'node:crypto';

import {inQueue,labels,decisions,needsNote} from '../frontend/src/api/workflow.mjs';
export const businessRoles = Object.keys(labels).filter(r=>r!=='citizen');
export async function matchRole(user,db,role,id){
  const {member}=await locate(user,db);
  return member?.role===role && (role==='company_admin'||!!member.staffId && member.staffId===String(id||'').trim().toUpperCase());
}
const randomId = () => randomBytes(12).toString('hex');
const check = (valid, status=422) => {
  if (!valid) throw Object.assign(new Error('Invalid workspace request'), { workspaceStatus: status });
};
const clean = (value, max=100) => {
  check(typeof value === 'string' && value.trim() && value.length <= max && !/[\x00-\x1f]/.test(value));
  return value.trim();
};
const path = id => 'pilot/teams/' + id + '.json';
const directory = user => 'pilot/links/' + user.id + '.json';
const memberOf = (team,user) => team?.people.find(m => m.id === user.id);
async function locate(user, db) {
  const link = await db.read(directory(user));
  if (!link) return {};
  const doc = await db.read(path(link.value.code));
  return { link, doc, member: memberOf(doc?.value,user) };
}
export async function assignedRole(user, db) {
  return (await locate(user,db)).member?.role;
}
export async function workspace(user, input, db) {
  const { op } = input;
  const { link, doc, member } = await locate(user,db);
  const now = new Date().toISOString();
  const self = { id:user.id, name:user.name };
  const empty = { state:'empty', ref:user.id.slice(0,10) };
  if (op === 'get' && !member) return empty;
  if (op === 'create' || op === 'join') {
    check(!member,409);
    const create = op === 'create';
    const code = create ? randomId() : clean(input.code,24).toLowerCase();
    check(/^[a-f0-9]{24}$/.test(code));
    const found = create ? null : await db.read(path(code));
    check(create || found,404);
    const team = create ? { name:clean(input.name,70),code,people:[],reports:[],events:[] } : found.value;
    check(team.people.length < 50, 409);
    check(!memberOf(team,user),409);
    const person = {...self,role:create?'company_admin':'pending',since:now};
    team.people.push(person);
    team.events.unshift({at:now, actor:self.name, event:create?'Created workspace':'Requested access'});
    team.events=team.events.slice(0,100);
    // Reserve the personal slot first. A failed team write leaves no rights and is retryable.
    await db.save(directory(user), {code}, link?.etag);
    await db.save(path(code),team,found?.etag);
    return view(team,person);
  }
  check(member,403);
  const team=doc.value;
  for(const r of team.reports)if(r.status==='Reviewing')r.status='Reported';
  const owner=member.role==='company_admin';
  if(!owner && !['pending','citizen'].includes(member.role)){
    if(user.loginRole!==member.role||!user.staffId||member.staffId!==user.staffId){
      if(op==='get')return {state:'relogin',role:member.role};
      check(false,403);
    }
  }
  if (op==='get') return view(team,member);
  if (op==='close') {
    check(owner,403);
    check(input.confirm===team.code && team.people.length===1 && !team.reports.length,409);
    await db.remove(path(team.code),doc.etag);
    return empty;
  }
  let event;
  if (op==='leave' || op==='remove') {
    check(op==='leave' ? !owner : owner,403);
    const target=op==='leave'?member:team.people.find(p=>p.id===input.member);
    check(target && target.role!=='company_admin',403);
    team.people=team.people.filter(p=>p.id!==target.id);
    event='Removed '+target.name;
  } else if (op==='assign') {
    check(owner,403);
    const target=team.people.find(p=>p.id===input.member);
    check(target && target.role!=='company_admin' && input.role!=='company_admin' && Object.hasOwn(labels,input.role));
    const staffId=input.role==='citizen'?'':clean(input.staffId,40).toUpperCase();
    check(!staffId||(/^[A-Z0-9][A-Z0-9._-]{2,39}$/.test(staffId)&&input.checked==='yes'));
    check(!staffId||!team.people.some(p=>p.id!==target.id&&p.staffId===staffId),409);
    target.staffId=staffId;
    target.checkedAt=now;
    target.role=input.role;
    target.vehicle=input.vehicle ? clean(input.vehicle,32):'';
    event=target.name+' assigned '+target.role;
  } else if (op==='report') {
    check(['citizen','driver','company_admin'].includes(member.role),403);
    check(team.reports.length<250,409);
    const kind=clean(input.kind,40);
    check(['Waterlogging','Damaged road','Bridge damage','Closure reported','Landslide','Accident','Other','Damaged Bridge','Flooded Road','Road Closed','Pothole','Debris','Road Accident','Fallen Electric Wire','Fire'].includes(kind));
    const location=clean(input.location,140);
    const id=input.observationId?clean(input.observationId,45).toUpperCase():randomId();
    if(input.observationId){
      check(/^FREP-[A-Z0-9-]{6,40}$/.test(id));
      const prior=team.reports.find(r=>r.id===id);
      if(prior){check(prior.author===user.id,409);return view(team,member);}
    }
    const track=member.role==='driver'?'fleet':input.track||'general';
    check(['general','fleet','bus'].includes(track));
    const city=clean(input.city,40);
    const pin=input.pin??null;
    check(pin===null||Array.isArray(pin)&&pin.length===2&&pin.every(Number.isFinite)&&Math.abs(pin[0])<=90&&Math.abs(pin[1])<=180);
    team.reports.unshift({id,kind,location,city,track,pin,by:member.name,author:member.id,vehicle:member.vehicle||'',
      note:input.note?clean(input.note,700):'',at:now,status:'Reported',history:[]});
    event='Reported '+kind+' #'+id;
  } else if (op==='review') {
    const report=team.reports.find(r=>r.id===input.report);
    check(report,404);
    check(report.author!==user.id,403);
    check(decisions(report,member.role).includes(input.status),403);
    check(input.version===report.history.length,409);
    if(input.status==='Assigned')report.crew=user.id;
    if(member.role==='field_crew'&&report.crew!==user.id){
      check(!team.people.some(p=>p.id===report.crew&&p.role==='field_crew'),403);
      report.crew=user.id;
    }
    check(!report.history.some(h=>h.actor===user.id&&h.role!==member.role),403);
    const note=needsNote(input.status)?clean(input.note,200):'';
    report.status=input.status;
    report.history.push({at:now,actor:user.id,role:member.role,by:user.name,status:report.status,note});
    event=report.status+' #'+report.id;
  } else check(false);
  team.events.unshift({at:now,actor:user.name,event});
  team.events=team.events.slice(0,100);
  await db.save(path(team.code),team,doc.etag);
  return op==='leave'?empty:view(team,member);
}
function view(team,member){
  const base={name:team.name,role:member.role,ref:member.id.slice(0,10)};
  if (member.role==='pending') return {...base,state:'pending'};
  const owner=member.role==='company_admin';
  const reports=team.reports.filter(r=>inQueue(member.role,r.status)).filter(r=>!['citizen','driver'].includes(member.role)||r.author===member.id)
    .map(({author,crew,...r})=>({...r,mine:author===member.id,
      canWork:!crew||crew===member.id||!team.people.some(p=>p.id===crew&&p.role==='field_crew'),
      history:r.history.map(({actor,...h})=>['citizen','driver'].includes(member.role)?{at:h.at,status:h.status,role:h.role}:h)}));
  return {...base,state:'active',vehicle:member.vehicle,reports,
    ...(owner?{code:team.code,people:team.people,events:team.events}:{})};
}

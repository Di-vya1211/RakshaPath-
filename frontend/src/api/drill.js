// Offline exercise only. This module deliberately has no API or session dependency.
import {labels,decisions,needsNote} from './workflow.mjs';
export const roles=labels;
export const sites = ['Gate 2','River Bridge','Bus Depot','Market Road'];
export const units = ['Crew 01','Crew 02','Ambulance 01'];
export const inspectionUnits=row=>row.pin?['Inspection A','Inspection B']:units.slice(0,2);
export const hazards = ['Waterlogging','Damaged bridge','Road obstruction','Accident / SOS'];
export const transport = {
  transport_officer:['Reported','Propose diversion','Proposed'],
  district_officer:['Proposed','Approve diversion','Approved'],
  depot_manager:['Approved','Activate diversion','Diverted'],
  gov_admin:['Diverted','Restore regular route','Reported']
};
export function startDrill(){
  return {
    cases:[
      {id:101,site:0,kind:hazards[0],status:'Assigned',unit:units[0]},
      {id:102,site:1,kind:hazards[3],status:'Reported'},
      {id:103,site:3,kind:hazards[2],status:'Field verified',note:'Barrier observed at the junction.'}
    ],
    offDuty:[], buses:Array(4).fill('Regular'), events:[], revision:0
  };
}
export const available=(state,unit)=>!state.offDuty.includes(unit)&&
  !state.cases.some(c=>c.unit===unit&&['Assigned','Accepted','Arrived','Recheck'].includes(c.status));
export function act(state,role,{action,id,unit,kind,site,track='general',note='',photo}){
  const next=structuredClone(state);
  const item=next.cases.find(c=>c.id===id);
  const check=valid=>{if(!valid)throw Error('This action is unavailable. Check the latest task status.');};
  let detail=action;
  if(['citizen','driver'].includes(role) && action==='Report'){
    check(hazards.includes(kind)&&Number.isInteger(site)&&sites[site]&&next.cases.length<50);
    const number=101+next.cases.length;
    next.cases.unshift({id:number,site,kind,track:role==='driver'?'fleet':track,status:'Reported'});
    detail='RP-'+number+' reported at '+sites[site];
  }else if(role==='admin'&&action==='Toggle duty'){
    check(units.includes(unit));
    if(next.offDuty.includes(unit)){
      next.offDuty=next.offDuty.filter(x=>x!==unit);detail=unit+' on duty';
    }else{
      check(available(state,unit));next.offDuty.push(unit);detail=unit+' off duty';
    }
  }else{
    check(item&&decisions(item,role).includes(action));
    if(action==='Assigned'){
      check(inspectionUnits(item).includes(unit)&&available(state,unit));
      item.unit=unit;
    }
    if(needsNote(action)){
      check(typeof note==='string'&&note.trim().length>0&&note.length<=180);
      item.note=note.trim();
      if(photo){
        check(typeof photo==='string'&&photo.startsWith('data:image/jpeg;base64,')&&photo.length<70000);
        item.photo=photo;
      }
    }
    item.status=action;
    (item.history??=[]).push({role,action,note,time:Date.now()});
    if(item.track==='bus')next.buses[item.site]=action==='Resolved'?'Regular':action;
    detail=caseId(id)+' · '+item.status;
  }
  next.events.unshift({role,detail,time:Date.now()});
  next.events=next.events.slice(0,60);
  next.revision++;
  return next;
}

export const exerciseKey='rakshapath:exercise:v2';
export const caseId=id=>typeof id==='number'?'RP-'+id:id;
export function readExercise(){
  const data=JSON.parse(localStorage.getItem(exerciseKey)||'null');
  return data?.cases && data?.buses ? data : startDrill();
}
export function addObservation(data,row){
  if(data.cases.some(c=>c.id===row.id))return data;
  if(data.cases.length>=50)throw Error('Practice queue full. Reset the exercise to clear saved cases.');
  if(!/^FREP-[A-Z0-9-]{6,40}$/i.test(row.id)||!Array.isArray(row.pin)||row.pin.length!==2||
     !row.pin.every(Number.isFinite)||Math.abs(row.pin[0])>90||Math.abs(row.pin[1])>180)throw Error('Valid report ID and pin required.');
  const item={...row,site:row.id,track:'general',status:'Reported',history:[]};
  return {...data,revision:data.revision+1,cases:[item,...data.cases],
    events:[{role:'citizen',time:Date.now(),detail:row.id+' sent to Field Crew'},...data.events].slice(0,60)};
}

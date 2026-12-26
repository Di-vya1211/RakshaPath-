import OperationsMap from './OperationsMap';
import React, { useEffect, useState, useRef } from 'react';
import { Building2, RefreshCw, ShieldCheck, Download } from 'lucide-react';
import { api } from '../api/client';

import {labels,decisions,needsNote,nextRole,stages} from '../api/workflow.mjs';
import {CITY_PRESETS} from '../api/embeddedEngine';
import Hospitals from './Hospitals';
const roles={...labels,pending:'Awaiting approval'};
const field='w-full min-w-0 p-2.5 text-sm bg-[#FFF9F5] rounded-xl border border-[#EBDACA]';
const card='bg-white p-4 sm:p-5 border border-[#F0E5DD] rounded-2xl space-y-3 shadow-sm min-w-0';
const primary='raksha-btn-primary rounded-xl py-2.5 px-4 text-sm font-bold';
const secondary='border border-[#EBDACA] rounded-xl px-3 py-2 bg-white text-sm font-semibold';
const heading='font-display text-lg font-bold';
const date=t=>new Date(t).toLocaleString('en-IN',{dateStyle:'medium',timeStyle:'short'});
function exportCsv(reports){
  const rows=[['Report','Time UTC','Hazard','Location','Vehicle','Reporter','Note','Status','Last review'],
    ...reports.map(r=>[r.id,r.at,r.kind,r.location,r.vehicle,r.by,r.note,r.status,r.history.at(-1)?.note||''])];
  const csv=rows.map(row=>row.map(cell=>{
    const text=String(cell).replace(/"/g,'""');
    return '"' + (/^\s*[=+@-]/.test(text)?"'":'')+text+'"';
  }).join(',')).join('\r\n');
  const url=URL.createObjectURL(new Blob(['\ufeff',csv],{type:'text/csv;charset=utf-8'}));
  const a=document.createElement('a');a.href=url;a.download='RakshaPath-team-reports.csv';a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1500);
}
export default function BusinessView({ onLogin, onHome, onLogout }) {
  const [data,set]=useState(null);
  const [error,fail]=useState('');
  const [busy,wait]=useState(false);
  const [filter,choose]=useState('All');
  const [message,say]=useState('');
  const [pin,setPin]=useState(null);
  const [city,setCity]=useState('delhi');
  const [assigned,setAssigned]=useState({});
  const lock=useRef(false);
  async function run(op, args={}, form){
    if(lock.current)return;
    lock.current=true;wait(true);fail('');say('');
    try {
      const next=await api.workspace({op,...args});
      set(next);
      if(op==='report'){setPin(null);form?.reset();choose('All');say('Report saved for your team.');}
      if(op==='assign')say('Team access updated.');
    }catch(e){
      if(e.status===401)set({state:'guest'});
      else {
        if(e.status===403||op==='get')set(null);
        fail(({403:'Access denied. After approval sign out, then log in with your assigned role and employee ID.',404:'Company code or record not found.',
          409:'Record changed or pilot limit reached. Refresh and check before retrying.',
          422:'Check the entered details and try again.'})[e.status]||'Connection failed. Refresh to check the last saved state.');
      }
    }finally{lock.current=false;wait(false);}
  }
  useEffect(()=>{
    const reload=()=>run('get');
    reload();
    window.addEventListener('focus',reload);
    const timer=setInterval(()=>{if(document.visibilityState==='visible'&&!document.activeElement?.closest('form'))reload();},30000);
    return ()=>{clearInterval(timer);window.removeEventListener('focus',reload);};
  },[]);
  const submit=(op,extra={})=>e=>{
    e.preventDefault();
    const f=e.currentTarget;
    run(op,{...Object.fromEntries(new FormData(f)),...extra},f);
  };
  const owner=data?.role==='company_admin';
  const reports=data?.reports||[];
  const open=reports.filter(r=>!!stages[r.status]).length;
  const visible=reports.filter(r=>filter==='All'||filter===r.status)
    .sort((a,b)=>Number(!!decisions(b,data.role).length)-Number(!!decisions(a,data.role).length));
  return <main className="h-[100dvh] overflow-auto bg-[#FFF9F5] text-[#202124] text-sm">
    <div className="max-w-5xl mx-auto p-4 sm:p-7 space-y-4 [overflow-wrap:anywhere]">
      <nav className="flex gap-2 items-center flex-wrap">
        <button onClick={onHome} className="mr-auto flex gap-2 items-center font-bold"><ShieldCheck className="text-orange-600"/>RakshaPath · Map</button>
        <button disabled={busy} onClick={()=>run('get')} className={secondary}><RefreshCw size={14} className="inline"/> Refresh</button>
        {data && data.state!=='guest' && <button disabled={busy} onClick={onLogout} className={secondary}>Log out</button>}
      </nav>
      <div className="rounded-2xl bg-[#FCE9DD] p-5">
        <div className="flex gap-2 items-center text-xs text-orange-900 font-bold"><Building2 size={16}/> BUSINESS PILOT</div>
        <h1 className="text-2xl sm:text-3xl font-bold mt-2">{data?.name||'Fleet safety workspace'}</h1>
        <p className="mt-1">{data?.role && roles[data.role]+' · '}{data?.vehicle && data.vehicle+' · '}Internal team reports only. No emergency dispatch or official road closures.</p>
      </div>
      <div role="status" className={error?'text-red-800 font-semibold':'text-[#785034]'}>{busy?'Connecting…':error||message}</div>
      <fieldset disabled={busy} className="min-w-0 space-y-4 disabled:opacity-70">
      {data?.state==='relogin'&&<p className={card}>Log out and sign in as {roles[data.role]} using your approved employee ID. If your ID is missing, ask your owner to update Team access.</p>}
      {data?.state==='guest' && <section className={card}>
        <h2 className={heading}>Start with your personal account</h2>
        <p>Sign up once as a Citizen, or log in with your existing ID. Then create a workspace or request access with your company code.</p>
        <button onClick={onLogin} className={primary}>Log in or sign up</button>
      </section>}
      {data?.state==='empty' && <div className="grid sm:grid-cols-2 gap-4">
        <form className={card} onSubmit={submit('create')}>
          <h2 className={heading}>Create a workspace</h2>
          <p>For fleet owners. You manage access to this private workspace. Company names are self-declared.</p>
          <input name="name" aria-label="Company name" placeholder="Company name" required maxLength={70} className={field}/>
          <button className={primary}>Create workspace</button>
        </form>
        <form className={card} onSubmit={submit('join')}>
          <h2 className={heading}>Join a team</h2>
          <p>Ask your manager for the code. Confirm your member reference <b>{data.ref}</b> with them separately.</p>
          <input name="code" aria-label="Company code" placeholder="Company code" required className={field}/>
          <button className={secondary}>Request access</button>
        </form>
      </div>}
      {data?.state==='pending' && <section className={card}>
        <h2 className={heading}>Waiting for owner approval</h2>
        <p>Confirm your reference <b>{data.ref}</b> with your manager. Refresh after approval.</p>
        <button className={secondary} onClick={()=>run('leave')}>Cancel request</button>
      </section>}
      {data?.state==='active' && <>
        <div className="grid grid-cols-3 gap-2">
          {[[reports.length,'Reports'],[open,'Open'],[reports.filter(r=>r.status==='Resolved').length,'Resolved']].map(([n,label])=>
            <div className={card} key={label}><strong className="block text-2xl">{n}</strong>{label}</div>)}
        </div>
        <OperationsMap onPin={['citizen','driver','company_admin'].includes(data.role)?(pt,c)=>{setPin(pt);setCity(c);say('Location attached. Confirm the pin in the report form.');}:undefined}/>
        {owner && <section className={card}>
          <h2 className={heading}>Team access · {data.people.length}/50</h2>
          <p>Share this company code privately. Verify the member reference with the employee before granting access.</p>
          <div className="flex gap-2 items-center flex-wrap"><code className="font-bold">{data.code}</code>
            <button className={secondary} onClick={async()=>{try{await navigator.clipboard.writeText(data.code);say('Code copied.');}catch{say('Select the company code to copy it.');}}}>Copy code</button></div>
          {data.people.filter(p=>p.role!=='company_admin').map(p=>
            <form key={p.id+p.role} className="border-t pt-3 flex flex-wrap gap-2 items-center" onSubmit={submit('assign',{member:p.id})}>
              <div className="w-full"><b>{p.name}</b> · {p.id.slice(0,10)} · {roles[p.role]}</div>
              <select name="role" className={field+' sm:max-w-48'} aria-label="Team role" defaultValue={p.role==='pending'?'citizen':p.role} onChange={e=>setAssigned({...assigned,[p.id]:e.target.value})}>
                {Object.keys(labels).filter(k=>k!=='company_admin').map(r=><option value={r} key={r}>{roles[r]}</option>)}
              </select>
              {(assigned[p.id]||p.role)!=='citizen'&&(assigned[p.id]||p.role)!=='pending'&&<>
                <input className={field+' sm:max-w-48'} name="staffId" required defaultValue={p.staffId} pattern="[A-Za-z0-9][A-Za-z0-9._\-]{2,39}" placeholder="Unique employee ID"/>
                <label><input type="checkbox" required name="checked" value="yes"/> I checked the employee ID, identity and role against our official roster.</label>
              </>}
              <input className={field+' sm:max-w-48'} name="vehicle"  defaultValue={p.vehicle} placeholder="Vehicle ID (optional)" maxLength={32}/>
              <button className={primary}>{p.role==='pending'?'Approve':'Update'}</button>
              <button type="button" className={secondary} onClick={()=>window.confirm('Remove this member or request?')&&run('remove',{member:p.id})}>Remove</button>
            </form>)}
        </section>}
        <p className="rounded-xl bg-orange-50 p-3">Internal verification only. For urgent help call <a href="tel:112" className="underline font-bold">112</a> without waiting for review.</p>
        {['company_admin','citizen','driver'].includes(data.role)&&<form className={card} onSubmit={submit('report',{pin})}>
           {pin&&<p>Shared incident pin · {pin.join(', ')} <button className="underline" type="button" onClick={()=>setPin(null)}>Remove pin</button></p>}
          <label>Incident city<select className={field} name="city" value={city} onChange={e=>{setPin(null);setCity(e.target.value)}}>{CITY_PRESETS.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}<option value="other">Other · include town below</option></select></label>
          {data.role!=='driver'&&<select className={field} name="track" aria-label="Response type"><option value="general">General incident</option><option value="fleet">Company fleet</option><option value="bus">Public transport</option></select>}
          <h2 className={heading}>Report a road hazard</h2>
          <div className="grid sm:grid-cols-2 gap-2">
            <select name="kind" aria-label="Hazard" className={field}>{['Waterlogging','Damaged road','Bridge damage','Closure reported','Landslide','Accident','Other'].map(k=><option key={k}>{k}</option>)}</select>
            <input name="location" className={field} required maxLength={140} placeholder="Road, direction and landmark"/>
          </div>
          <input name="note" className={field} maxLength={300} placeholder="Observation (optional). Avoid personal details."/>
          <button disabled={reports.length>=250} className={primary}>Send to team</button>
          {owner && <p className="text-xs text-gray-600">{reports.length}/250 pilot reports used</p>}
        </form>}
        <section className={card}>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className={heading+' mr-auto'}>{data.role==='driver'?'My reports':'Team reports'}</h2>
            <select aria-label="Filter status" className={secondary} value={filter} onChange={e=>choose(e.target.value)}>{['All',...Object.keys(stages),'Resolved','Rejected','Dismissed'].map(k=><option key={k}>{k}</option>)}</select>
            {data.role!=='driver' && visible.length>0 && <button onClick={()=>exportCsv(visible)} className={secondary}><Download size={15} className="inline"/> Export CSV</button>}
          </div>
          <p>Updates every 30 seconds when idle. Field Crew → Dispatcher → Commander → team action → closure. Resolved means internal closure.</p>
          {!visible.length && <p className="text-gray-500">No matching reports.</p>}
          {visible.map(r=><article className="border-t pt-3 space-y-2" key={r.id}>
            <p><b>{r.kind} · {r.location}</b> <span className="text-orange-900 bg-orange-50 rounded-lg px-2 py-1">{r.status}</span></p>
            <p className="text-xs">#{r.id} · {date(r.at)} · {r.by} {r.vehicle}</p>
            <p>{r.note}</p>
            {r.pin&&<a target="_blank" rel="noreferrer" className="underline" href={'https://www.openstreetmap.org/?mlat='+r.pin[0]+'&mlon='+r.pin[1]}>Incident pin · {r.pin.join(', ')}</a>}
            <p className="font-semibold">{r.city} · {r.track} · Next step — {nextRole(r.status)}</p>
            <details><summary className="cursor-pointer">Emergency hospitals</summary><Hospitals city={r.city} point={r.pin}/></details>
            {r.history.map(h=><p key={h.at} className="text-xs">{date(h.at)} · {roles[h.role]} {h.by} · {h.status} · {h.note}</p>)}
            {!r.mine && (data.role!=='field_crew'||r.canWork) && decisions(r,data.role).length>0 &&
              <form key={r.history.length} className="flex flex-wrap gap-2" onSubmit={submit('review',{report:r.id,version:r.history.length})}>
                <select aria-label="Decision" name="status" className={secondary}>{decisions(r,data.role).map(s=><option key={s}>{s}</option>)}</select>
                {needsNote(decisions(r,data.role)[0])&&<input name="note" required maxLength={200} placeholder="Observation or action taken (required)" className={field+' sm:max-w-xs'}/>}
                <button className={primary}>Save review</button>
              </form>}
          </article>)}
        </section>
        {owner && <details className={card}><summary className="cursor-pointer font-bold">Recent team activity</summary>
          {data.events.map((event,i)=><p key={i}>{date(event.at)} · {event.actor} · {event.event}</p>)}</details>}
        {!owner && <button className={secondary} onClick={()=>window.confirm('Leave this workspace?')&&run('leave')}>Leave team</button>}
        {owner && !reports.length && data.people.length===1 && <button className={secondary} onClick={()=>window.confirm('Delete this empty workspace?')&&run('close',{confirm:data.code})}>Close empty workspace</button>}
      </>}
      </fieldset>
    </div>
  </main>;
}

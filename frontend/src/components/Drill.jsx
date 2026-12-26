import {api} from '../api/client';
import {observation} from '../api/reportBridge';
import {CITY_PRESETS} from '../api/embeddedEngine';
import {inspectionUnits,addObservation} from '../api/drill';
import {inQueue,decisions,needsNote,nextRole} from '../api/workflow.mjs';
import React,{useState,useEffect} from 'react';
import {ShieldCheck,ArrowLeft,RotateCcw,MapPin,CheckCircle2} from 'lucide-react';
import {exerciseKey as key,caseId,readExercise,roles,sites,units,hazards,transport,startDrill,available,act} from '../api/drill';


const card='rounded-2xl p-4 sm:p-5 bg-white border border-[#F0E5DD] shadow-sm min-w-0 space-y-3';
const input='max-w-full min-w-0 p-2.5 border border-[#ECDACE] rounded-xl bg-white text-sm';
const button='px-4 py-2.5 rounded-xl text-sm font-bold bg-[#BF5016] text-white hover:bg-[#A84110] disabled:opacity-50';
const sub='text-xs font-bold tracking-wide uppercase text-[#92502C]';
import OperationsMap from './OperationsMap';
const titles={field_crew:'Field assignments',dispatcher:'Incident queue',commander:'Command centre',admin:'Team & activity',citizen:'Report a hazard'};
const load=readExercise;
function initial(){try{return load();}catch{return startDrill();}}
function Case({row,role,state,send,focus}){
  const [note,setNote]=useState('');
  const [photo,setPhoto]=useState('');
  const [error,setError]=useState('');
  const [reading,read]=useState(false);
  async function attach(file){
    setPhoto('');setError('');
    if(!file)return;
    if(file.size>5000000 || !['image/png','image/jpeg','image/webp'].includes(file.type))return setError('Choose a PNG, JPEG or WebP up to 5 MB.');
    read(true);
    try{
      const image=await createImageBitmap(file);
      const canvas=document.createElement('canvas');
      const scale=Math.min(1,260/Math.max(image.width,image.height));
      canvas.width=Math.max(1,Math.round(image.width*scale));canvas.height=Math.max(1,Math.round(image.height*scale));
      canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);
      image.close();
      setPhoto(canvas.toDataURL('image/jpeg',0.62));
    }catch{setError('Could not open this image.');}finally{read(false);}
  }
  const choices=decisions(row,role);const verifying=choices.length>0&&needsNote(choices[0]);
  const free=inspectionUnits(row).filter(u=>available(state,u));
  return <article className="p-4 rounded-xl border border-[#EFDED1] space-y-3 bg-[#FFFCFA]">
    <div className="flex gap-2 items-center flex-wrap justify-between">
      <span className={sub}>{caseId(row.id)}</span><span className="bg-[#FCE9DD] text-[#8F4114] rounded-full px-3 py-1 text-xs font-bold">{row.status}</span>
    </div>
    <h3 className="font-bold text-base">{row.kind}</h3>
    <p className="text-sm"><MapPin size={15} className="inline"/> {row.location||sites[row.site]} · {row.unit||'Awaiting assignment'}</p>
    {row.pin&&<div className="space-y-1 break-words text-sm"><p>{row.description}</p><p>{row.pin.join(', ')} · {row.condition}</p>
      {row.citizenPhoto&&<img src={row.citizenPhoto} alt="Citizen evidence" className="max-h-36"/>}
      {row.voice&&<audio controls src={row.voice} className="max-w-full"/>}
    </div>}
    {row.status==='Field verified'&&role==='field_crew'&&<a className="block underline font-bold text-orange-900" href="#/demo/dispatcher">Sent to Dispatcher · Open queue</a>}
    <button className={input} onClick={()=>focus(row.site)}>Show on map</button>
    {row.note && role!=='citizen' && <p className="text-sm break-words">Latest note · {row.note}</p>}
    {(photo||row.photo)&&role!=='citizen'&&<img className="rounded-xl max-h-32" src={photo||row.photo} alt="Practice evidence"/>}
    {role==='field_crew'&&row.status==='Reported'&&(free.length?
      <form className="flex flex-wrap gap-2" onSubmit={e=>{e.preventDefault();send({action:'Assigned',id:row.id,unit:new FormData(e.target).get('unit')});}}>
        <select className={input} aria-label="Choose response unit" name="unit" defaultValue={row.kind===hazards[3]&&free.includes(units[2])?units[2]:free[0]}>{free.map(u=><option key={u}>{u}</option>)}</select>
        <button className={button}>Accept &amp; Start Inspection</button>
      </form>:<p>No free units. Complete a field task or check duty status.</p>)}
    {verifying&&<div className="space-y-2">
      <label className="block text-sm font-semibold">Observation / decision (required)
        <textarea className={input+' w-full font-normal mt-1'} maxLength={180} placeholder="Describe your practice observation" value={note} onChange={e=>setNote(e.target.value)}/>
      </label>
      {role==="field_crew"&&<label className="block text-xs">Optional sample photo · Stored in this browser until reset. Avoid personal data.
        <input className="block mt-2 w-full" type="file" accept="image/jpeg,image/png,image/webp" onChange={e=>attach(e.target.files[0])}/>
      </label>}
      {error&&<p role="alert">{error}</p>}
    </div>}
    <div className="flex gap-2 flex-wrap">{choices.filter(c=>c!=="Assigned").map(action=>
      <button className={button} key={action} disabled={verifying&&(!note.trim()||reading)} onClick={()=>send({id:row.id,action,note,photo})}>{{Accepted:'Start inspection',Arrived:'Mark arrived', 'Field verified':'Verify & send to Dispatcher'}[action]||action}</button>)}</div>
    <p className="text-xs font-bold">{row.track||'general'} · Next — {nextRole(row.status)}</p>
    {row.history?.map((h,i)=><p key={i} className="text-xs break-words">{roles[h.role]} · {h.action} · {h.note}</p>)}
  </article>;
}
export default function Drill({role}){
  const [data,setData]=useState(initial);
  const [status,tell]=useState('');
  const [site,pick]=useState(null);
  const [reset,ask]=useState(false);
  const params=new URLSearchParams(window.location.search);
  const [city,cityChange]=useState(()=>CITY_PRESETS.find(c=>c.id===params.get('city'))?.id||'agra');
  const [query,edit]=useState(()=>params.get('report')||'');
  const [lookup,search]=useState(()=>query?{city,id:query.trim().toUpperCase()}:null);
  const [remote,setRemote]=useState([]);
  const [notice,info]=useState('');
  const [reload,refresh]=useState(0);
  const existing=data.cases.find(c=>c.id===lookup?.id);
  useEffect(()=>{
    if(role!=='field_crew')return;
    let cancelled=false,loading=false;
    async function update(){
      if(loading||cancelled)return;
      loading=true;
      try{
        const list=await api.getFieldReports(city,null,true);
        if(cancelled)return;
        const found=[];
        for(const r of list){
          if(r.region_id!==city||!['pending','submitted','under_verification'].includes(r.verification_status))continue;
          try{
            const item=observation(r);
            if(!item.pin.every(Number.isFinite)||Math.abs(item.pin[0])>90||Math.abs(item.pin[1])>180)continue;
            found.push({...item,status:'Reported',site:item.id,track:'general'});
          }catch{/* Skip incomplete records. */}
        }
        setRemote(found);info('');
      }catch{if(!cancelled){setRemote([]);info('Community service unavailable. Use Refresh to retry.');}}
      finally{loading=false;}
    }
    info('Loading pending reports…');update();
    const timer=setInterval(()=>{if(!document.hidden)update();},30000);
    return ()=>{cancelled=true;clearInterval(timer);};
  },[role,city,reload]);
  const pending=React.useMemo(()=>[
    ...data.cases.filter(c=>c.pin&&c.city===city&&decisions(c,'field_crew').length),
    ...remote.filter(c=>c.city===city&&!data.cases.some(local=>local.id===c.id))
  ],[data,remote,city]);
  const preview=role==='field_crew'&&!existing?pending.find(c=>c.id===lookup?.id):null;
  const matches=pending.filter(c=>c.id.toUpperCase().includes(query.trim().toUpperCase()));
  function selectReport(id){pick(null);search(id?{city,id}:null);}
  const featured=role==='field_crew'?(existing||preview):null;

  useEffect(()=>{
    const sync=e=>{if(e.key===key){setData(initial());tell('Exercise updated in another tab.');}};
    window.addEventListener('storage',sync);
    return ()=>window.removeEventListener('storage',sync);
  },[]);
  function send(payload){
    try{
      const current=load();
      if(payload && current.revision!==data.revision){setData(current);tell('Exercise changed. Review the new status before retrying.');return;}
      const base=payload?.action==='Assigned'&&preview&&payload.id===preview.id?addObservation(current,preview):current;
      let next=payload?act(base,role,payload):startDrill();
      if(payload?.action==='Assigned')next=act(next,role,{action:'Accepted',id:payload.id});
      if(payload)localStorage.setItem(key,JSON.stringify(next));else localStorage.removeItem(key);
      if(!payload){search(null);edit('');}
      setData(next);ask(false);pick(null);
      tell(payload?next.events[0].detail:'Exercise reset. Local practice photos and notes cleared.');
    }catch(e){tell(e.name==='Error'?e.message:'Save failed. Check browser storage or remove the photo.');}
  }
  function focus(i){
    pick(i);
    document.getElementById('operations').scrollIntoView({block:'start'});
  }
  const govt=Object.hasOwn(transport,role);
  const [from,label,to]=transport[role]||[];
  const mapData=React.useMemo(()=>({...data,cases:data.cases.filter(c=>inQueue(role,c.status))}),[data,role]);
  const visibleData=React.useMemo(()=>preview&&!existing?{...mapData,cases:[preview,...mapData.cases]}:mapData,[mapData,preview,existing]);
  const eligible=visibleData.cases;
  const roster=eligible.some(r=>r.pin)?[...inspectionUnits({pin:true}),...units]:units;
  const rows=eligible.filter(c=>site===null||site===c.site)
    .sort((a,b)=>Number(!!decisions(b,role).length)-Number(!!decisions(a,role).length));
  const open=eligible.filter(c=>!['Resolved','Rejected'].includes(c.status));
  const queue=role==='field_crew'?pending.length:open.filter(r=>decisions(r,role).length).length;
  return <main className="h-[100dvh] overflow-y-auto bg-[#FFF9F5] text-[#202124] text-sm">
    <div className="max-w-6xl mx-auto px-4 py-5 space-y-4">
      <div className="flex gap-3 items-center justify-between flex-wrap">
        <h1 className="font-bold text-xl"><ShieldCheck className="inline text-orange-600"/> RakshaPath</h1>
        <a className="font-semibold underline" href="#/login"><ArrowLeft size={16} className="inline"/> Back to login</a>
      </div>
      <div className="bg-[#FCE9DD] rounded-xl p-3 text-[#7C3510]"><b>Interactive demo</b> · Real basemap with fictional reports and units. Citizen pins stay fixed. Nothing is sent to emergency services. Changes stay in this browser.</div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><p className={sub}>{roles[role]}</p><h2 className="text-2xl font-bold">{titles[role]||(govt?'Public transport operations':'Company operations')}</h2></div>
        <label className="text-xs font-semibold">Switch demo role
          <select className={input+' block mt-1'} value={role} onChange={e=>{window.location.hash='#/demo/'+e.target.value;}}>
            {Object.entries(roles).map(([id,name])=><option key={id} value={id}>{name}</option>)}
          </select>
        </label>
      </div>
      {role==='field_crew'&&<section className={card}>
        <h3 className="font-bold text-lg">Pending citizen reports · {pending.length}</h3>
        <p className="text-xs">Select a city to see recent community reports and open browser tasks. Updates every 30 seconds.</p>
        <div className="flex flex-wrap gap-2">
          <select aria-label="Report city" className={input} value={city} onChange={e=>{cityChange(e.target.value);edit('');selectReport(null);setRemote([]);}}>
            {CITY_PRESETS.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <input className={input+' flex-1'} aria-label="Report ID" placeholder="Filter by ID (optional)" value={query} onChange={e=>{edit(e.target.value);selectReport(null);}}/>
          {query&&<button className={input} onClick={()=>{edit('');selectReport(null);}}>Show all</button>}
          <button className={input} onClick={()=>refresh(n=>n+1)}>Refresh</button>
        </div>
        {notice&&<p role="status" className="text-xs">{notice}</p>}
        {!notice&&!matches.length&&!featured&&<p>No pending reports match this city and filter.</p>}
        <div className="max-h-60 overflow-auto">
          {matches.map(c=><div key={c.id} className="flex items-center gap-2 justify-between border-t py-2 flex-wrap">
            <div><b>{c.kind}</b><p className="text-xs text-stone-600">{c.id} · {c.status} · {new Date(c.at).toLocaleString('en-IN')}</p></div>
            <button className={button} onClick={()=>selectReport(c.id===featured?.id?null:c.id)}>{c.id===featured?.id?'Close report':'Open report'}</button>
          </div>)}
        </div>
        {preview&&<p className="text-xs">Accepting saves a practice copy on this browser. The original report stays unchanged.</p>}
        {featured&&<Case key={featured.id+featured.status} row={featured} role={role} state={data} send={send} focus={focus}/>}
      </section>}
      <div className="grid grid-cols-3 gap-2">
        {[[queue,'Awaiting you'],[roster.filter(u=>available(data,u)).length,'Free units'],[data.buses.filter(s=>s==='Diverted').length,'Diversions']].map(([n,t])=>
          <div key={t} className="p-3 sm:p-4 bg-white border border-orange-100 rounded-xl"><b className="block text-xl">{n}</b><span className="text-xs text-stone-600">{t}</span></div>)}
      </div>
      {status&&<div role="status" className="rounded-xl bg-stone-100 p-3"><CheckCircle2 size={16} className="inline"/> {status}</div>}
      <OperationsMap data={visibleData} govt={govt} site={site} pick={pick}/>
      <div className="grid gap-4 lg:grid-cols-[1.25fr_1fr] items-start">
        <section className={card}>
          <a className="underline font-bold" href="#/reports">Original Citizen reports</a><p>Field Crew → Dispatcher → Commander → action & closure. Use Switch demo role for each handoff.</p>
          {role==='admin'&&<><h3 className="font-bold text-lg">Unit availability</h3>
            {units.map(unit=><div key={unit} className="flex justify-between gap-2 items-center border-b pb-2"><b>{unit}</b>
              {available(data,unit)||data.offDuty.includes(unit)?<button className={input} onClick={()=>send({action:'Toggle duty',unit})}>{data.offDuty.includes(unit)?'Set on duty':'Set off duty'}</button>:<span>Assigned</span>}
            </div>)}</>}
          {['citizen','driver'].includes(role)&&<form className="grid gap-2" onSubmit={e=>{e.preventDefault();const f=new FormData(e.target);send({action:'Report',track:f.get('track'),kind:f.get('kind'),site:Number(f.get('site'))});}}>
            {role==='citizen'&&<select name="track" className={input} aria-label="Response type"><option value="general">General incident</option><option value="fleet">Company fleet</option><option value="bus">Public transport</option></select>}
            <label>Practice incident<select className={input+' w-full'} name="kind">{hazards.map(h=><option key={h}>{h}</option>)}</select></label>
            <label>Sample location<select className={input+' w-full'} name="site">{sites.map((s,i)=><option key={s} value={i}>{s}</option>)}</select></label>
            <button className={button} disabled={data.cases.length>=50}>Submit demo report</button>
          </form>}
          <div className="flex flex-wrap justify-between items-center gap-2"><h3 className="font-bold text-lg">{role==='field_crew'?'My tasks':'Incident reports'}</h3>
            <select className={input} aria-label="Filter sample location" value={site??''} onChange={e=>pick(e.target.value===''?null:e.target.value.startsWith('FREP-')?e.target.value:Number(e.target.value))}><option value="">All locations</option>{eligible.filter(c=>c.pin).map(c=><option key={c.id} value={c.id}>{c.id}</option>)}{sites.map((s,i)=><option key={s} value={i}>{s}</option>)}</select>
          </div>
          {!rows.length&&<p>No matching cases. Dispatcher receives verified or disputed field reports.</p>}
          {rows.some(r=>r.pin)&&<h4 className={sub}>Citizen reports · {featured?"Selected case above map":"Browser practice"}</h4>}
          {rows.filter(r=>r.pin&&r.id!==featured?.id).map(row=><Case key={row.id+row.status} row={row} role={role} state={data} send={send} focus={focus}/>)}
          {!rows.some(r=>r.pin)&&site===null&&<p className="text-sm">No saved Citizen form reports here yet. <a className="underline" href="#/reports">Find a report by city or ID</a></p>}
          {rows.some(r=>!r.pin)&&<details open={!rows.some(r=>r.pin)} className="space-y-3"><summary className="cursor-pointer font-bold">Sample scenarios</summary>
            {rows.filter(r=>!r.pin).map(row=><Case key={row.id+row.status} row={row} role={role} state={data} send={send} focus={focus}/>)}
          </details>}
        </section>
        <aside className="grid gap-4 min-w-0">
          {role!=='citizen'&&<section className={card}>
            <h3 className="font-bold text-lg">Response units</h3>
            {roster.map(unit=>{
              const task=open.find(c=>c.unit===unit&&['Assigned','Accepted','Arrived'].includes(c.status));
              return <div key={unit} className="flex justify-between items-center gap-2 border-t pt-2">
                <b>{unit}</b>{task?<button className={input} onClick={()=>focus(task.site)}>{caseId(task.id)} · {task.status}</button>:<span>{available(data,unit)?'Available':'Off duty'}</span>}
              </div>;
            })}
          </section>}
          <section className={card}>
            <h3 className="font-bold text-lg">Activity across roles</h3>
            {!data.events.length&&<p>Try RP-101 as Field Crew, then switch to Commander.</p>}
            <div className="max-h-72 overflow-auto">{data.events.map((ev,i)=><div key={i} className="border-t py-2"><span className={sub}>{roles[ev.role]}</span> · {new Date(ev.time).toLocaleTimeString()}<p>{ev.detail}</p></div>)}</div>
            {reset?<div className="space-y-2"><p>Clear all sample changes and photos for this browser?</p>
              <button className={button} onClick={()=>send(null)}>Clear exercise</button> <button className={input} onClick={()=>ask(false)}>Cancel</button></div>:
              <button className={input} onClick={()=>ask(true)}><RotateCcw size={15} className="inline"/> Reset demo</button>}
          </section>
        </aside>
      </div>
    </div>
  </main>;
}

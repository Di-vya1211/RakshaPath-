import Hospitals from './Hospitals';
import React,{useState,useRef,useEffect,useMemo} from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {CITY_PRESETS,NETWORK_NODES} from '../api/embeddedEngine';
import {sites,units,available} from '../api/drill';

const control='rounded-xl border border-orange-100 bg-white p-2 text-sm font-semibold max-w-full';
const offsets=[[.016,-.018],[.018,.024],[-.018,-.014],[-.014,.022]];
const coords=node=>[node.lat,node.lon];
const nodeFor=text=>{const span=document.createElement('span');span.textContent=text;return span;};
export default function OperationsMap({data,govt,site,pick,onPin}){
 const [city,setCity]=useState(()=>{
   try{return CITY_PRESETS.find(c=>c.id===sessionStorage.getItem('rp:mapCity'))||CITY_PRESETS[0];}
   catch{return CITY_PRESETS[0];}
 });
 const [sat,setSat]=useState(false),[large,expand]=useState(false);
 const [layers,setLayers]=useState({Reports:true,Units:true,Facilities:true});
 const [pins,setPins]=useState({}),[target,setTarget]=useState('');
 const [gps,setGps]=useState(null),[message,tell]=useState(''),[tileFail,fail]=useState(false);
 const [routes,setRoutes]=useState([]),[choice,choose]=useState(0),[progress,report]=useState('');
 const container=useRef(),map=useRef(),request=useRef();
 const places=useMemo(()=>{
   const points=Object.fromEntries(Object.entries(NETWORK_NODES).filter(([id,n])=>
    n.district===city.district||n.state===city.name||[city.defaultOrigin,city.defaultDest].includes(id)));
   if(data)sites.forEach((name,i)=>{points['sample'+i]={name:'Demo · '+name,lat:city.coords[1]+offsets[i][0],lon:city.coords[0]+offsets[i][1]};});
   data?.cases.filter(c=>c.pin).forEach(c=>{points[c.id]={name:c.id+' · '+c.kind,lat:c.pin[0],lon:c.pin[1]};});
   return {...points,...pins};
 },[city,pins,data]);
 const [start,from]=useState(city.defaultOrigin);
 const end=typeof site==='string'&&places[site]?site:typeof site==='number'?'sample'+site:target||city.defaultDest;
 useEffect(()=>{clear();},[site]);
 const route=routes[choice];
 function clear(){
   request.current?.abort();setRoutes([]);choose(0);report('');
 }
 function destination(id){clear();setTarget(id.startsWith("sample")||id.startsWith("FREP-")?"":id);if(data)pick(id.startsWith('FREP-')?id:id.startsWith('sample')?Number(id.slice(6)):null);}
 useEffect(()=>{
   const m=map.current=L.map(container.current,{scrollWheelZoom:false}).setView([...city.coords].reverse(),12);
   m.on('click',e=>{
     const {lat,lng}=e.latlng;
     const box=document.createElement('div');
     for(const type of ['Start','Destination']){
       const b=document.createElement('button');b.textContent='Set '+type;b.style.cssText='padding:8px;color:#a43c12;font-weight:bold';
       b.onclick=()=>{
         clear();setPins(old=>({...old,[type]:{lat,lon:lng,name:type+' pin'}}));
         if(type==='Start')from(type);else destination(type);
         m.closePopup();
       };box.append(b);
     }
     L.popup().setLatLng(e.latlng).setContent(box).openOn(m);
   });
   const observer=new ResizeObserver(()=>m.invalidateSize());observer.observe(container.current);
   function escape(e){if(e.key==='Escape')expand(false);}
   window.addEventListener('keydown',escape);
   return ()=>{request.current?.abort();observer.disconnect();m.remove();map.current=null;window.removeEventListener('keydown',escape);};
 },[]);
 useEffect(()=>{
   const url=sat?'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}':'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
   fail(false);
   const tiles=L.tileLayer(url,{maxZoom:19,attribution:sat?'Imagery © Esri and contributors':'© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'}).addTo(map.current);
   tiles.on('tileerror',()=>fail(true));tiles.on('tileload',()=>fail(false));
   return ()=>{tiles.off('tileerror');tiles.off('tileload');tiles.remove();};
 },[sat]);
 useEffect(()=>{
   const m=map.current,group=L.layerGroup().addTo(m);
   function mark(point,label,color,action,radius=8){
     const marker=L.circleMarker(point,{radius,color:'white',weight:2,fillColor:color,fillOpacity:1}).addTo(group);
     marker.bindTooltip(nodeFor(label));marker.bindPopup(nodeFor(label));
     if(action)marker.on('click',action);
   }
   if(route)L.polyline(route.geometry.coordinates.map(([x,y])=>[y,x]),{color:'#2358bf',weight:5}).addTo(group);
   if(layers.Facilities)Object.entries(places).forEach(([id,n])=>{
     if(['Hospital','Relief Shelter'].includes(n.category))mark(coords(n),n.name+' · Availability unknown','#047857',()=>destination(id));
   });
   if(data)sites.forEach((name,i)=>{
     const point=coords(places['sample'+i]);
     const rows=data.cases.filter(c=>c.site===i&&!['Rejected','Resolved'].includes(c.status));
     if(layers.Reports&&(rows.length||govt)){
       const label=govt?'Bus '+(14+i)+' · '+data.buses[i]:rows.map(r=>r.kind+' · '+r.status).join(', ');
       mark(point,'Demo · '+name+' · '+label,govt?'#7744bb':rows.some(r=>r.status==='Advisory')?'#b91c1c':'#e46811',()=>destination('sample'+i),11);
     }
   });
   if(data&&layers.Reports)data.cases.filter(c=>c.pin&&!['Resolved','Rejected'].includes(c.status)).forEach(c=>mark(c.pin,c.id+' · '+c.kind+' · '+c.status,'#cb5216',()=>destination(c.id),11));
   if(data&&layers.Units)units.forEach((unit,i)=>{
     if(data.offDuty.includes(unit))return;
     const task=data.cases.find(c=>c.unit===unit&&!available(data,unit)&&!['Resolved','Rejected','Verified','Advisory'].includes(c.status));
     const [lat,lon]=task?.pin||coords(places['sample'+(task?.site??i)]);
     mark([lat-.004,lon+.004],'Demo · '+unit+' · '+(task?.status||'Free'),'#0369a1',null,7);
   });
   for(const [id,name] of [[start,'A'],[end,'B']]){
     L.marker(coords(places[id]),{icon:L.divIcon({className:'',html:'<b style="display:block;background:#242d39;color:white;text-align:center;border-radius:50%;border:2px solid white;line-height:24px">'+name+'</b>',iconSize:[28,28],iconAnchor:[14,33]})}).bindPopup(nodeFor(places[id].name)).addTo(group);
   }
   if(gps)mark(gps,'My GPS','#be185d',null,10);
   return ()=>group.remove();
 },[places,data,govt,layers,gps,route,start,end]);
 function fit(){
   const points=route?route.geometry.coordinates.map(([x,y])=>[y,x]):[coords(places[start]),coords(places[end])];
   if(data&&!route&&site==null)sites.forEach((_,i)=>points.push(coords(places['sample'+i])));
   if(!route&&typeof site==='string'&&places[site]){map.current.setView(coords(places[site]),15,{animate:false});return;}
   map.current.fitBounds(points,{padding:[42,42],maxZoom:15,animate:false});
 }
 useEffect(fit,[places,start,end,route,site]);
 function locate(){
   if(!navigator.geolocation)return tell('GPS unavailable');
   tell('Locating…');
   navigator.geolocation.getCurrentPosition(({coords:c})=>{
     if(!map.current)return;
     const point=[c.latitude,c.longitude];setGps(point);map.current.setView(point,15);tell('Pink · My GPS accuracy ±'+Math.round(c.accuracy)+' m');
   },()=>tell('GPS unavailable. Check location permission.'),{timeout:12000,enableHighAccuracy:true});
 }
 async function preview(){
   clear();const controller=request.current=new AbortController();
   report('Loading road preview…');
   const timeout=setTimeout(()=>controller.abort('timeout'),14000);
   try{
     const path=[start,end].map(id=>coords(places[id]).reverse().join(',')).join(';');
     const res=await fetch('https://router.project-osrm.org/route/v1/driving/'+path+'?overview=full&geometries=geojson&steps=true&alternatives=true',{signal:controller.signal,credentials:'omit'});
     const result=await res.json();
     if(!res.ok||!result.routes?.[0]?.geometry?.coordinates?.length)throw Error();
     if(!controller.signal.aborted){setRoutes(result.routes);report('');}
   }catch{if(!controller.signal.aborted||controller.signal.reason==='timeout')report('Road preview unavailable. Check the pins or retry.');}
   finally{clearTimeout(timeout);}
 }
 return <section id="operations" className={'bg-white rounded-2xl border border-orange-100 p-3 space-y-3 '+(large?'fixed inset-0 z-[2000] overflow-auto':'')}>
  <div className="flex flex-wrap items-center gap-2">
   <h3 className="font-bold text-lg mr-auto">{govt?'Transport map':data?'Exercise map':'Route planner'}</h3>
   <select aria-label="Map city" className={control} value={city.id} onChange={e=>{
     const next=CITY_PRESETS.find(c=>c.id===e.target.value);try{sessionStorage.setItem('rp:mapCity',next.id);}catch{/* session storage disabled */}
     clear();setPins({});setCity(next);from(next.defaultOrigin);setTarget('');pick?.(null);map.current.closePopup();
   }}>{CITY_PRESETS.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select>
   <button className={control} onClick={()=>setSat(!sat)}>{sat?'Street map':'Satellite'}</button>
   <button className={control} onClick={locate}>My GPS</button>
   <button className={control} onClick={fit}>Fit map</button>
   <button className={control} onClick={()=>expand(!large)}>{large?'Exit full screen':'Full screen'}</button>
  </div>
  <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_280px]">
   <div ref={container} className="relative isolate rounded-xl min-w-0" style={{height:large?'72dvh':'clamp(290px,45vh,510px)'}}/>
   <div className="grid gap-2 content-start min-w-0 text-xs">
    {tileFail&&<p role="alert">Map tiles unavailable. Try switching layers or reconnecting.</p>}
    {message&&<p>{message}</p>}
    <div className="flex gap-2 flex-wrap">{Object.keys(layers).filter(k=>data||k==='Facilities').map(k=><label key={k}><input type="checkbox" checked={layers[k]} onChange={()=>setLayers({...layers,[k]:!layers[k]})}/> {k==='Reports'&&govt?'Buses':k}</label>)}</div>
    <p>{data&&(govt?'Purple · Demo buses. ':'Orange/red · Demo reports/advisories. ')}{data&&'Blue · Sample units. '}Green · Hospitals & shelters, availability unknown.</p>
    <p>Tap the map to set pins or select a location.</p>
    {[start,end].map((value,i)=><label key={i} className="font-bold min-w-0">{i?'B · Destination':'A · Start'}
      <select className={control+' w-full mt-1'} value={value} onChange={e=>{clear();if(i)destination(e.target.value);else from(e.target.value);}}>
       {Object.entries(places).map(([id,n])=><option key={id} value={id}>{n.name}</option>)}
      </select></label>)}
    <button className="bg-[#BF5016] text-white rounded-xl font-bold p-3 disabled:opacity-50" disabled={start===end||progress.startsWith('Loading')} onClick={preview}>Preview driving route</button>
    <p>Preview sends A & B to public OSRM. No traffic, hazard or vehicle clearance checks. GPS only centres the map.</p>
    <p role="status">{progress}</p>
    {routes.map((r,i)=><button className={control} key={i} aria-pressed={choice===i} onClick={()=>choose(i)}>{choice===i?'✓ ':''}Route {i+1} · {(r.distance/1000).toFixed(1)} km · ~{Math.ceil(r.duration/60)} min</button>)}
    {route&&<details><summary className="cursor-pointer font-semibold">Road steps</summary><ol className="max-h-36 overflow-auto">{route.legs.flatMap(l=>l.steps).map((s,i)=><li className="py-1" key={i}>{s.maneuver.type} {s.maneuver.modifier} · {s.name||'Unnamed road'} · {Math.round(s.distance)} m</li>)}</ol></details>}
   </div>
  </div>
  {onPin&&<button className={control} onClick={()=>onPin(coords(places[end]),end==='Destination'||end.startsWith('FREP-')?'other':city.id)}>Attach destination B to team report</button>}
  <Hospitals city={end==='Destination'||end.startsWith('FREP-')?'other':city.id} point={coords(places[end])}/>
 </section>;
}

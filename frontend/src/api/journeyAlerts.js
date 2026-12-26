import { CITY_PRESETS } from './embeddedEngine.js';
import { haversineKm } from './reportUtils.js';

const valid = p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]) &&
  Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90;

export function alertArea(point) {
  if (!valid(point)) return null;
  let closest = null, distance = 35;
  for (const city of CITY_PRESETS) {
    const km = haversineKm(point[1],point[0],city.coords[1],city.coords[0]);
    if (km <= distance) {closest=city;distance=km;}
  }
  return closest;
}

// Approximate local point-to-segment distance. Nearby does not imply a road is closed.
function nearby([lon,lat],line) {
  const scale = Math.cos(lat*Math.PI/180);
  for (let i=1;i<line.length;i++) {
    const a=line[i-1], b=line[i];
    if(!valid(a)||!valid(b))continue;
    const x=(a[0]-lon)*scale, y=a[1]-lat;
    const dx=(b[0]-a[0])*scale, dy=b[1]-a[1];
    const t=Math.max(0,Math.min(1,-(x*dx+y*dy)/(dx*dx+dy*dy||1)));
    if(Math.hypot(x+t*dx,y+t*dy)*111.2 <= 0.3)return true;
  }
  return false;
}

export function matchJourney(groups,route,origin,destination) {
  const alerts=[], incidents=[], seen=new Set();
  const line=route?.safe_corridor?.coordinates;
  if(!Array.isArray(line)||line.length<2||route.source==='estimated'||!valid(origin)||!valid(destination))
    return {alerts,incidents};
  const close=(a,b)=>valid(a)&&haversineKm(a[1],a[0],b[1],b[0])<=2;
  if(!close(line[0],origin)||!close(line.at(-1),destination))return {alerts,incidents};
  for (const {area, forecast, reports} of groups) {
    const add=(item,list)=>{
      const p=[item.lon,item.lat];
      if (!valid(p) || (item.region_id && item.region_id!==area.id) ||
        item.is_synthetic || item.is_demo || /simulation|synthetic|demo/i.test([item.data_origin,item.mode_badge,item.source].join(' ')) ||
        item.resolved_at || ['resolved','closed','dismissed','cancelled'].includes(item.status) ||
        ['rejected','duplicate'].includes(item.verification_status) ||
        (item.expires_at && !(Date.parse(item.expires_at)>Date.now())) ||
        !nearby(p,line)) return;
      const id=item.id||item.alert_id||[item.affected_corridor,...p].join(':');
      if(seen.has(id))return;
      seen.add(id);
      list.push({...item,areaLabel:area.name});
    };
    // Legacy regional predictions have no location and may use a relocated sample graph.
    if(forecast?.region_id===area.id && !forecast.data_sources_used?.some(s=>/scenario/i.test(s)))
      for(const a of forecast.alerts||[]) if(a.affected_corridor) add(a,alerts);
    if(Array.isArray(reports))for(const r of reports)if(r)add(r,incidents);
  }
  return {alerts,incidents};
}

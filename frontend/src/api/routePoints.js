import { haversineKm } from './reportUtils.js';

export function point(pair) {
  if (!Array.isArray(pair) || pair.length < 2) return null;
  const parts=pair.slice(0,2);
  if (!parts.every(v=>typeof v==='number'||(typeof v==='string'&&v.trim()))) return null;
  const [x,y]=parts.map(Number);
  return Math.abs(x)<=180 && Math.abs(y)<=90 ? [x,y] : null;
}
export function connects(line,start,end) {
  if(!Array.isArray(line) || line.length<2 || !line.every(p=>Array.isArray(p)&&Number.isFinite(p[0])&&Number.isFinite(p[1])))return false;
  const near=(a,b)=>haversineKm(a[1],a[0],b[1],b[0])<=2;
  return near(start,line[0]) && near(end,line.at(-1));
}
export function endpointsOnly(start,end,reason='unavailable') {
  if(!start||!end)return { source:'missing_points' };
  return {
    source:'endpoints_only', reason, is_road_verified:false,
    straight_line_km:Math.round(haversineKm(start[1],start[0],end[1],end[0])*10)/10,
  };
}

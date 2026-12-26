import {exerciseKey,readExercise,addObservation} from './drill';
import {api} from './client';
const titles={waterlogging:'Waterlogging',flooded_road:'Flooded Road',road_closed:'Road Closed',pothole:'Pothole',damaged_bridge:'Damaged Bridge',debris:'Debris',road_accident:'Road Accident',landslide:'Landslide',fallen_electric_wire:'Fallen Electric Wire',fire:'Fire'};
const line=s=>String(s||'').replace(/\s+/g,' ').trim();
function asData(blob){
 if(!blob)return Promise.resolve(null);
 if(blob.size>1200000)throw Error('Practice attachment too large. Use a file under 1.2 MB.');
 return new Promise((resolve,reject)=>{
   const reader=new FileReader();
   reader.onload=()=>resolve(reader.result);
   reader.onerror=()=>reject(Error('Could not read attachment.'));
   reader.readAsDataURL(blob);
 });
}
export function practiceRows(){return readExercise().cases.filter(c=>c.pin);}
export function displayRow(c){
 return {id:c.id,hazard_type:c.kind,description:[c.location,c.description||c.note].filter(Boolean).join(' · '),
   created_at:c.at,lat:c.pin?.[0],lon:c.pin?.[1],workflow:c.status,history:c.history||[]};
}
export function observation(r){
 const id=r.id||'FREP-'+crypto.randomUUID().replaceAll('-','').slice(0,16).toUpperCase();
 if(!/^FREP-[A-Z0-9-]{6,40}$/i.test(id))throw Error('Unsupported report ID.');
 if(r.lat==null||r.lon==null)throw Error('Missing report pin.');
 const pin=[Number(r.lat),Number(r.lon)];
 const city=r.region_id||'other';
 const kind=titles[r.hazard_type]||'Other';
 const location=line(r.district||city);
 const condition=line(r.road_condition).replaceAll('_',' ');
 const description=line(r.description||r.notes||r.title);
 const note=[kind==='Other'?line(r.hazard_type):'',condition,r.water_depth_cm>0?r.water_depth_cm+' cm':'',description].filter(Boolean).join(' · ');
 return {id,city,kind,location,pin,condition,description:note,at:r.created_at||r.reported_at||new Date().toISOString()};
}
export async function forward(r,team,photo,voice){
 const row=observation(r);
 const {id,city,kind,location,pin,description:note}=row;
 if(team){
   if(photo||voice)throw Error('Private team supports text and pin only. Remove attachments before sending.');
   if(note.length>700)throw Error('Shorten notes and landmark to under 650 characters.');
   const result=await api.workspace({op:'report',observationId:id,city,kind,location,pin,note});
   return result.reports.filter(c=>c.mine&&c.id.startsWith('FREP-'));
 }
 if(photo&&!['image/jpeg','image/png','image/webp'].includes(photo.type))throw Error('Choose a JPEG, PNG or WebP photo.');
 row.citizenPhoto=await asData(photo);row.voice=await asData(voice);
 const next=addObservation(readExercise(),row);
 localStorage.setItem(exerciseKey,JSON.stringify(next));
 return next.cases.filter(c=>c.pin);
}

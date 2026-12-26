import React from 'react';
const contacts={
 delhi:['AIIMS New Emergency Ward','Ansari Nagar, New Delhi','01126594405','https://www.aiims.edu/index.php?Itemid=3608&id=1747&lang=en&option=com_content&view=article'],
 agra:['Pushpanjali Hospital & Research Centre','Delhi Gate, Agra','7505400400','https://pushpanjalihospital.in/contact-us.html'],
 mumbai:['P. D. Hinduja Hospital','Veer Savarkar Marg, Mahim, Mumbai','02224452575','https://www.hindujahospital.com/contact-us-helpline/'],
 varanasi:['IMS BHU Trauma Centre','BHU, Varanasi','05422309461','https://trauma.bhu.ac.in/'],
 prayagraj:['United Medicity Hospital','Rawatpur, Prayagraj Airport','1800120344344','https://www.unitedmedicity.com/hospital/contact'],
 lucknow:['Medanta · Ambulance','Lucknow','1068','https://www.medanta.org/lucknow-ambulance-services'],
 dehradun:['Max Hospital · Ambulance','Dehradun','01357193333','https://www.maxhealthcare.in/ambulance/emergency-ambulance-in-dehradun'],
 rishikesh:['AIIMS Emergency','Rishikesh','01352462503','https://aiimsrishikesh.edu.in/a1_1/?page_id=2330']
};
export default function Hospitals({city,point}){
 const entry=contacts[city];
 const query=point?point.join(','):entry?.[1];
 return <section className="p-4 space-y-2 rounded-xl bg-orange-50 text-sm text-stone-800">
  <b>Emergency directory · Beds unknown</b>
  {entry?<><p>{entry[0]} · {entry[1]}</p>
   <div className="flex flex-wrap gap-3 font-semibold underline text-orange-900">
    <a href={'tel:'+entry[2]}>{entry[2]}</a>
    <a href={entry[3]} target="_blank" rel="noreferrer">Hospital website</a>
    {city==='delhi'&&<a href="https://health.delhi.gov.in/our-services" target="_blank" rel="noreferrer">Delhi ICU bed dashboard links</a>}
   </div></>:<p>No local directory entry.</p>}
  {point&&<Nearby key={point.join(",")} point={point}/>}
  {query&&<a className="block underline font-bold" target="_blank" rel="noreferrer" href={'https://www.google.com/maps/search/?api=1&query='+encodeURIComponent('emergency hospitals near '+query)}>Search Google Maps near {point?'destination B':'this area'} ↗</a>}
  <p className="text-xs">Selected city contacts only. Confirm capacity and access by phone. For emergencies call <a className="underline" href="tel:112">112</a>.</p>
 </section>
}

function Nearby({point}){
 const [rows,set]=React.useState(null);
 const [state,say]=React.useState('');
 const [lat,lon]=point;
 async function search(){
   say('Searching…');set(null);
   try{
     const query='[out:json][timeout:12];nwr(around:15000,'+lat+','+lon+')["amenity"="hospital"]["emergency"="yes"]["name"];out center 120;';
     const res=await fetch('https://overpass-api.de/api/interpreter?data='+encodeURIComponent(query),{credentials:'omit',signal:AbortSignal.timeout(18000)});
     if(!res.ok)throw Error();
     const result=await res.json();
     if(result.remark)throw Error();
     const hospitals=result.elements.map(e=>{
       const p=e.center||e;
       const km=Math.hypot((p.lat-lat)*111,(p.lon-lon)*111*Math.cos(lat*Math.PI/180));
       return {km,name:e.tags.name,area:[e.tags['addr:street'],e.tags['addr:city']].filter(Boolean).join(', '),url:'https://www.openstreetmap.org/'+e.type+'/'+e.id};
     }).filter(h=>Number.isFinite(h.km)&&h.km<=15).sort((a,b)=>a.km-b.km);
     set(hospitals.slice(0,10));say(hospitals.length?'Approximate straight-line distances · © OpenStreetMap contributors':'No matching emergency tags. Coverage may be incomplete.');
   }catch{say('Search unavailable. Try the map link or phone directory.');}
 }
 return <div className="space-y-2 border-t pt-2">
   <button className="rounded-lg bg-white border px-3 py-2 font-bold" disabled={state==='Searching…'} onClick={search}>Find emergency hospitals within 15 km</button>
   <p className="text-xs">Sends this pin to Overpass on click. Community listings, service and beds unconfirmed.</p>
   <p role="status">{state}</p>
   {rows?.map(h=><p key={h.url}><a className="underline" href={h.url} target="_blank" rel="noreferrer">{h.name}</a> · {h.km.toFixed(1)} km {h.area}</p>)}
 </div>;
}

import React, { useEffect, useState } from 'react';

const topics = {
  mountain: 'Landslides, narrow passes and trail restrictions',
  coastal: 'Flooding, tides and cyclone advisories',
  public_transport: 'Bus dimensions, bridge limits and approved diversions',
  commercial_fleet: 'Load limits, vehicle access and delivery restrictions',
  urban: 'Underpasses, waterlogging and local closures',
  emergency_response: 'Authorized dispatch instructions'
};

export default function TravelContext({ mode, region }) {
  const [context, setContext] = useState(null);
  const [info, setInfo] = useState(null);
  useEffect(() => {
    const abort = new AbortController();
    setContext(null);
    setInfo(null);
    const get = async path => {
      const query = new URLSearchParams({ selected_mode: mode, region_id: region });
      const r = await fetch('/api/v1/' + path + '?' + query, { signal: abort.signal });
      if (!r.ok) throw new Error('Reference unavailable');
      return r.json();
    };
    (async () => {
      const { context: c } = await get('travel-modes');
      if (abort.signal.aborted) return;
      setContext(c);
      const mt = c.activated_modules.includes('mountain_landslide');
      const coast = c.activated_modules.includes('flood_waterlogging');
      if (mt || coast) {
        const d = await get(mt ? 'mountain/trails' : 'coastal/evacuation');
        if (!abort.signal.aborted) setInfo(d);
      }
    })().catch(() => { if (!abort.signal.aborted) setInfo({ failed: true }); });
    return () => abort.abort();
  }, [mode, region]);

  const modules = context?.activated_modules || [];
  const selected = mode === 'auto' ? (modules.includes('mountain_landslide') ? 'mountain'
    : modules.includes('flood_waterlogging') ? 'coastal' : 'urban') : mode;
  return <div className="mt-2 rounded-xl bg-orange-50 p-3 text-xs text-orange-950">
    <strong>{mode === 'auto' ? 'Regional' : mode.replaceAll('_',' ')} checks</strong>
    <div>{topics[selected]} · Live restrictions unverified. This advisory does not certify vehicle access.</div>
    {info?.failed && <div>Regional reference unavailable.</div>}
    {info?.trails && <details className="mt-2"><summary>Trail directory · opening status unknown</summary>
      {info.trails.map(t => <div key={t.trail_id}>{t.name} · {t.state}</div>)}</details>}
    {info?.guidance && <div className="mt-2">{info.guidance.official_guidance_priority}</div>}
  </div>;
}

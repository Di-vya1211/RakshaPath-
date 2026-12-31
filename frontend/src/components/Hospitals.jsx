import React from 'react';
import { t } from '../api/i18n';

const contacts = {
  delhi: ['AIIMS New Emergency Ward', 'Ansari Nagar, New Delhi', '01126594405', 'https://www.aiims.edu/index.php?Itemid=3608&id=1747&lang=en&option=com_content&view=article'],
  agra: ['Pushpanjali Hospital & Research Centre', 'Delhi Gate, Agra', '7505400400', 'https://pushpanjalihospital.in/contact-us.html'],
  mumbai: ['P. D. Hinduja Hospital', 'Veer Savarkar Marg, Mahim, Mumbai', '02224452575', 'https://www.hindujahospital.com/contact-us-helpline/'],
  varanasi: ['IMS BHU Trauma Centre', 'BHU, Varanasi', '05422309461', 'https://trauma.bhu.ac.in/'],
  prayagraj: ['United Medicity Hospital', 'Rawatpur, Prayagraj Airport', '1800120344344', 'https://www.unitedmedicity.com/hospital/contact'],
  lucknow: ['Medanta · Ambulance', 'Lucknow', '1068', 'https://www.medanta.org/lucknow-ambulance-services'],
  dehradun: ['Max Hospital · Ambulance', 'Dehradun', '01357193333', 'https://www.maxhealthcare.in/ambulance/emergency-ambulance-in-dehradun'],
  rishikesh: ['AIIMS Emergency', 'Rishikesh', '01352462503', 'https://aiimsrishikesh.edu.in/a1_1/?page_id=2330'],
};

export default function Hospitals({ city, point, lang = 'en' }) {
  const entry = contacts[city];
  const query = point ? point.join(',') : entry?.[1];
  return (
    <section className="p-4 space-y-2 rounded-xl bg-orange-50 border border-amber-200 text-sm text-stone-800">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <b>{t(lang, 'fac_dir_title')}</b>
        <span className="px-2 py-0.5 rounded bg-amber-100 border border-amber-300 text-amber-950 text-[10px] font-bold uppercase">
          {t(lang, 'fac_phone_unverified')}
        </span>
      </div>
      {entry ? (
        <>
          <p>{entry[0]} · {entry[1]}</p>
          <div className="text-xs text-stone-700">
            {t(lang, 'fac_source')}: {lang === 'hi' ? 'चयनित निर्देशिका (लाइव नहीं)' : 'Static selected directory (not live)'} ·{' '}
            {t(lang, 'fac_last_updated')}: {t(lang, 'fac_unknown')}
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs font-semibold text-orange-900">
            <span className="px-2 py-0.5 rounded bg-white border border-amber-300 text-amber-900">
              {entry[2]} ({t(lang, 'fac_phone_unverified')})
            </span>
            <a className="underline" href={entry[3]} target="_blank" rel="noreferrer">
              {t(lang, 'fac_dir_website')}
            </a>
            {city === 'delhi' && (
              <a className="underline" href="https://health.delhi.gov.in/our-services" target="_blank" rel="noreferrer">
                {lang === 'hi' ? 'दिल्ली ICU बेड डैशबोर्ड लिंक' : 'Delhi ICU bed dashboard links'}
              </a>
            )}
          </div>
        </>
      ) : (
        <p className="text-xs">{lang === 'hi' ? 'इस शहर के लिए निर्देशिका प्रविष्टि उपलब्ध नहीं है।' : 'No local directory entry.'}</p>
      )}

      <div className="flex flex-wrap gap-2 pt-1">
        <a
          href="tel:112"
          className="px-3 py-1.5 rounded-lg bg-red-600 text-white text-xs font-bold"
        >
          {t(lang, 'fac_call_112')}
        </a>
        <a
          href="tel:108"
          className="px-3 py-1.5 rounded-lg bg-white border border-red-300 text-red-700 text-xs font-bold"
        >
          {t(lang, 'fac_call_108')}
        </a>
      </div>

      {point && <Nearby key={point.join(',')} point={point} lang={lang} />}
      {query && (
        <a
          className="block underline font-bold text-xs"
          target="_blank"
          rel="noreferrer"
          href={'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent('emergency hospitals near ' + query)}
        >
          {t(lang, 'fac_dir_maps')} ↗
        </a>
      )}
      <p className="text-xs text-stone-700">{t(lang, 'fac_dir_unverified_note')}</p>
    </section>
  );
}

function Nearby({ point, lang = 'en' }) {
  const [rows, set] = React.useState(null);
  const [state, say] = React.useState('');
  const [lat, lon] = point;
  async function search() {
    say(lang === 'hi' ? 'खोजा जा रहा है…' : 'Searching…');
    set(null);
    try {
      const query = '[out:json][timeout:12];nwr(around:15000,' + lat + ',' + lon + ')["amenity"="hospital"]["emergency"="yes"]["name"];out center 120;';
      const res = await fetch('https://overpass-api.de/api/interpreter?data=' + encodeURIComponent(query), {
        credentials: 'omit',
        signal: AbortSignal.timeout(18000),
      });
      if (!res.ok) throw Error();
      const result = await res.json();
      if (result.remark) throw Error();
      const hospitals = result.elements
        .map((e) => {
          const p = e.center || e;
          const km = Math.hypot((p.lat - lat) * 111, (p.lon - lon) * 111 * Math.cos((lat * Math.PI) / 180));
          return {
            km,
            name: e.tags.name,
            area: [e.tags['addr:street'], e.tags['addr:city']].filter(Boolean).join(', '),
            url: 'https://www.openstreetmap.org/' + e.type + '/' + e.id,
          };
        })
        .filter((h) => Number.isFinite(h.km) && h.km <= 15)
        .sort((a, b) => a.km - b.km);
      set(hospitals.slice(0, 10));
      say(
        hospitals.length
          ? lang === 'hi'
            ? 'अनुमानित सीधी दूरी · © OpenStreetMap योगदानकर्ता (बेड अज्ञात)'
            : 'Approximate straight-line distances · © OpenStreetMap contributors (beds unknown)'
          : lang === 'hi'
          ? 'कोई आपातकालीन टैग नहीं मिला। कवरेज अधूरा हो सकता है।'
          : 'No matching emergency tags. Coverage may be incomplete.'
      );
    } catch {
      say(
        lang === 'hi'
          ? 'खोज उपलब्ध नहीं। मैप लिंक या 112/108 का उपयोग करें।'
          : 'Search unavailable. Use the map link or call 112 / 108.'
      );
    }
  }
  return (
    <div className="space-y-2 border-t border-amber-200 pt-2">
      <button
        type="button"
        className="rounded-lg bg-white border border-amber-300 px-3 py-2 font-bold text-xs"
        disabled={state === 'Searching…' || state === 'खोजा जा रहा है…'}
        onClick={search}
      >
        {t(lang, 'fac_dir_overpass_btn')}
      </button>
      <p className="text-xs text-stone-700">{t(lang, 'fac_dir_overpass_note')}</p>
      <p role="status" className="text-xs">{state}</p>
      {rows?.map((h) => (
        <p key={h.url} className="text-xs">
          <a className="underline" href={h.url} target="_blank" rel="noreferrer">{h.name}</a> · {h.km.toFixed(1)} km {h.area}
        </p>
      ))}
    </div>
  );
}

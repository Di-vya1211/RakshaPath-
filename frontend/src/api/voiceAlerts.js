/**
 * Hindi (hi-IN, Devanagari) & English (en-IN) Voice Alert Helper using Web Speech API.
 * Supports turn-by-turn prompts, reroutes, closures, GPS status, deduplication,
 * repeat last instruction, and explicit on-screen text fallback when a voice is unavailable.
 */

export const SAMPLE_CLOSURE_ALERTS = {
  hi: 'डेमो चेतावनी: आगे अंडरपास बंद दिखाया गया है। कृपया वैकल्पिक मार्ग देखें।',
  en: 'DEMO alert: The underpass ahead is shown as closed. Please review the alternate route.',
};

export const VOICE_ALERT_TEMPLATES = {
  upcoming_waterlogging: {
    hi: 'आगे सड़क पर पानी भरा होने की सूचना है। सावधानी से चलें या दूसरा मार्ग देखें।',
    en: 'Waterlogging reported ahead. Proceed carefully or check an alternate route.',
  },
  road_closure_ahead: {
    hi: 'सावधान, आगे सड़क बंद होने की सूचना है। कृपया वैकल्पिक मार्ग चुनें।',
    en: 'Caution, a road closure is reported ahead. Please switch to an alternate route.',
  },
  demo_closure_ahead: {
    hi: 'डेमो चेतावनी: इस मार्ग पर एक परीक्षण सड़क बंदी दिखाई गई है।',
    en: 'DEMO alert: a simulated road closure is shown on this route.',
  },
  alternative_route_available: {
    hi: 'एक वैकल्पिक मार्ग उपलब्ध है। कृपया जांच लें।',
    en: 'An alternate route is available. Please review it.',
  },
  switched_to_alternative: {
    hi: 'वैकल्पिक मार्ग चुना गया है। आगे की स्थितियाँ स्थानीय स्तर पर जाँचें।',
    en: 'Switched to the alternate route. Verify local road conditions ahead.',
  },
  off_route: {
    hi: 'आप चयनित मार्ग से बाहर हैं। कृपया वापस मार्ग पर आएँ या पुनः गणना करें।',
    en: 'You are off the selected route. Recalculating from your current location.',
  },
  rerouting: {
    hi: 'आपके लिए नया मार्ग खोजा जा रहा है।',
    en: 'Rerouting from your current location.',
  },
  approaching_hazard: {
    hi: 'सावधान, आगे सड़क पर खतरा दर्ज किया गया है।',
    en: 'Caution, you are approaching a reported road hazard.',
  },
  route_changed: {
    hi: 'आपका मार्ग अपडेट किया गया है।',
    en: 'Your route has been updated.',
  },
  all_routes_closed: {
    hi: 'चेतावनी: सभी उपलब्ध मार्ग बंद हैं। आगे न बढ़ें और आपातकाल में 112 पर कॉल करें।',
    en: 'Warning: all available routes are closed. Do not proceed. Call 112 for emergency help.',
  },
  destination_reached: {
    hi: 'आप अपने गंतव्य के पास पहुँच गए हैं।',
    en: 'You have arrived near your destination.',
  },
  gps_signal_lost: {
    hi: 'GPS सिग्नल कमज़ोर या बंद है। कृपया सड़क के संकेतों का पालन करें।',
    en: 'GPS signal is weak or lost. Please follow road signs until signal returns.',
  },
  gps_signal_restored: {
    hi: 'GPS सिग्नल वापस आ गया है।',
    en: 'GPS signal has been restored.',
  },
};

let lastSpokenKey = '';
let lastSpokenAt = 0;
let lastSpokenText = '';
let lastSpokenLang = 'en';

function formatSpokenDistance(distanceM, lang = 'en') {
  const m = Number(distanceM);
  if (!Number.isFinite(m) || m <= 0) return '';
  if (m >= 1000) {
    const km = (m / 1000).toFixed(1);
    return lang === 'hi' ? `${km} किलोमीटर में` : `In ${km} kilometers,`;
  }
  const rounded = Math.max(50, Math.round(m / 50) * 50);
  return lang === 'hi' ? `${rounded} मीटर में` : `In ${rounded} meters,`;
}

/**
 * Generates localized turn-by-turn spoken instruction from a route segment.
 */
export function buildTurnInstruction(segment, lang = 'en', distanceM = null) {
  if (!segment) return '';
  const mType = String(segment.maneuver_type || '').toLowerCase();
  const mMod = String(segment.maneuver_modifier || '').toLowerCase();
  const road = String(segment.street_name || '').trim();
  const distPrefix = distanceM != null ? formatSpokenDistance(distanceM, lang) : '';

  if (mType === 'arrive') {
    return VOICE_ALERT_TEMPLATES.destination_reached[lang === 'hi' ? 'hi' : 'en'];
  }

  if (lang === 'hi') {
    let action = 'सीधे चलें';
    if (mMod.includes('uturn') || mType === 'uturn') action = 'यू-टर्न लें';
    else if (mType === 'roundabout' || mType === 'rotary') action = 'गोल चक्कर से निकलें';
    else if (mMod.includes('sharp left')) action = 'तेज़ बाएँ मुड़ें';
    else if (mMod.includes('sharp right')) action = 'तेज़ दाएँ मुड़ें';
    else if (mMod.includes('slight left')) action = 'हल्का बाएँ मुड़ें';
    else if (mMod.includes('slight right')) action = 'हल्का दाएँ मुड़ें';
    else if (mMod.includes('left')) action = 'बाएँ मुड़ें';
    else if (mMod.includes('right')) action = 'दाएँ मुड़ें';
    else if (mType === 'depart') action = 'शुरू करें';

    const onto = road ? `${road} पर ` : '';
    return `${distPrefix ? `${distPrefix} ` : ''}${onto}${action}।`.trim();
  }

  let action = 'continue straight';
  if (mMod.includes('uturn') || mType === 'uturn') action = 'make a U-turn';
  else if (mType === 'roundabout' || mType === 'rotary') action = 'take the roundabout';
  else if (mMod.includes('sharp left')) action = 'turn sharp left';
  else if (mMod.includes('sharp right')) action = 'turn sharp right';
  else if (mMod.includes('slight left')) action = 'keep left';
  else if (mMod.includes('slight right')) action = 'keep right';
  else if (mMod.includes('left')) action = 'turn left';
  else if (mMod.includes('right')) action = 'turn right';
  else if (mType === 'depart') action = 'head out';

  const onto = road ? ` onto ${road}` : '';
  const body = `${distPrefix ? `${distPrefix} ` : ''}${action}${onto}.`;
  return body.charAt(0).toUpperCase() + body.slice(1);
}

export function checkVoiceAvailability(lang = 'en') {
  const targetLang = lang === 'hi' ? 'hi-IN' : 'en-IN';
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return {
      available: false,
      voice: null,
      reason: `Speech synthesis is not supported on this browser. Showing ${targetLang} alerts as on-screen text.`,
    };
  }
  const voices = window.speechSynthesis.getVoices() || [];
  const targetPrefix = lang === 'hi' ? 'hi' : 'en';
  const matched =
    voices.find((v) => v.lang?.toLowerCase() === targetLang.toLowerCase()) ||
    voices.find((v) => v.lang?.toLowerCase().startsWith(targetPrefix));
  if (voices.length > 0 && !matched) {
    return {
      available: false,
      voice: null,
      reason:
        lang === 'hi'
          ? 'No Hindi (hi-IN) voice is installed on this browser/device. Showing alerts as Hindi text on screen.'
          : 'No English voice is installed on this browser/device. Showing alerts as text on screen.',
    };
  }
  return { available: true, voice: matched || null, reason: '' };
}

export function speakVoiceAlert(text, lang = 'en', muted = false, { force = false } = {}) {
  if (!text) return { spoken: false, textFallback: false, reason: 'Empty alert.', text: '' };
  const dedupeKey = `${lang}:${text}`;
  const now = Date.now();
  if (!force && dedupeKey === lastSpokenKey && now - lastSpokenAt < 15000) {
    return { spoken: false, textFallback: false, reason: 'Deduplicated recent alert.', text };
  }
  lastSpokenKey = dedupeKey;
  lastSpokenAt = now;
  lastSpokenText = text;
  lastSpokenLang = lang;

  if (muted) {
    return { spoken: false, textFallback: true, reason: 'Voice alerts muted — showing text alert.', text };
  }

  const avail = checkVoiceAvailability(lang);
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return { spoken: false, textFallback: true, reason: avail.reason, text };
  }
  // Never try to speak Hindi through a non-Hindi voice; show text fallback and tell the user clearly
  if (!avail.available) {
    return { spoken: false, textFallback: true, reason: avail.reason, text };
  }

  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = lang === 'hi' ? 'hi-IN' : 'en-IN';
    if (avail.voice) utter.voice = avail.voice;
    utter.rate = 0.96;
    window.speechSynthesis.speak(utter);
    return { spoken: true, textFallback: false, reason: '', text };
  } catch {
    return {
      spoken: false,
      textFallback: true,
      reason: 'Unable to play voice alert on this device. Showing on-screen text.',
      text,
    };
  }
}

export function speakVoiceEvent(eventType, lang = 'en', muted = false, options = {}) {
  const tpl = VOICE_ALERT_TEMPLATES[eventType];
  if (!tpl) return { spoken: false, textFallback: false, reason: 'Unknown alert template.', text: '' };
  const text = lang === 'hi' ? tpl.hi : tpl.en;
  return speakVoiceAlert(text, lang, muted, options);
}

export function getLastSpokenAlert() {
  return { text: lastSpokenText, lang: lastSpokenLang, at: lastSpokenAt };
}

export function repeatLastVoiceAlert(muted = false) {
  if (!lastSpokenText) {
    return { spoken: false, textFallback: false, reason: 'No previous voice instruction.', text: '' };
  }
  return speakVoiceAlert(lastSpokenText, lastSpokenLang, muted, { force: true });
}

export function stopVoiceAlert() {
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
  }
}

export function _resetVoiceAlertStateForTests() {
  lastSpokenKey = '';
  lastSpokenAt = 0;
  lastSpokenText = '';
  lastSpokenLang = 'en';
}

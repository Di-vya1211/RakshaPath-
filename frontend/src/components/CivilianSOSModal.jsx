import PinPicker from './PinPicker';
import React, { useState, useEffect, useRef } from 'react';
import {
  PhoneCall,
  X,
  Waves,
  Activity,
  Flame,
  Car,
  HeartPulse,
  AlertCircle,
  CheckCircle2,
  ShieldAlert,
  Send,
  MapPin,
  Share2,
  Clock,
  Copy,
  MessageSquare,
} from 'lucide-react';
import { api } from '../api/client';
import { getDevicePosition } from '../api/geolocation';
import { t } from '../api/i18n';
import {
  classifySosResult,
  buildSosSmsPayload,
  buildSmsHref,
  buildFamilyShareUrl,
} from '../api/sosShareStatus.mjs';

export default function CivilianSOSModal({
  currentUser,
  isOpen = false,
  onClose = () => {},
  regionId = 'lucknow',
  disasterType = 'flood',
  userGpsCoords = null,
  regionCenter = null,
  operatingMode = 'hybrid',
  lang = 'en',
  onReportSubmitted = () => {},
}) {
  const [selectedHazard, setSelectedHazard] = useState('medical_emergency');
  const [description, setDescription] = useState('');
  const [landmark, setLandmark] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [userConfirmed, setUserConfirmed] = useState(false);
  const [enableLiveShare, setEnableLiveShare] = useState(false);
  const [notifyContacts, setNotifyContacts] = useState(false);

  const [gpsStatus, setGpsStatus] = useState(userGpsCoords ? 'granted' : 'idle');
  const [gpsError, setGpsError] = useState('');
  const [gpsAccuracyM, setGpsAccuracyM] = useState(null);
  const [gpsTimestamp, setGpsTimestamp] = useState(null);
  const [locationSource, setLocationSource] = useState(userGpsCoords ? 'gps' : 'unset'); // 'unset' | 'gps' | 'manual_area'
  const [coords, setCoords] = useState(
    userGpsCoords ? { lat: userGpsCoords[1], lon: userGpsCoords[0] } : null
  );

  const CONTACTS_STORAGE_KEY = 'rakshapath_emergency_contacts' + (currentUser ? ':' + currentUser.user_id : '');
  const [contacts] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem(CONTACTS_STORAGE_KEY) || '[]');
    } catch {
      return [];
    }
  });

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [countdown, setCountdown] = useState(null);
  const [sosResult, setSosResult] = useState(null);
  const [copyFeedback, setCopyFeedback] = useState('');
  const [shareRevokeState, setShareRevokeState] = useState('idle'); // 'idle' | 'stopping' | 'stopped' | 'failed'
  const countdownTimerRef = useRef(null);

  const locationRequest = useRef(0);
  const handleAcquireGPS = async () => {
    const id = ++locationRequest.current;
    setCoords(null);
    setLocationSource('unset');
    setGpsError('');
    setGpsStatus('requesting');
    try {
      const { pos } = await getDevicePosition();
      if (id !== locationRequest.current) return;
      setCoords({ lat: pos.coords.latitude, lon: pos.coords.longitude });
      setLocationSource('gps');
      setGpsAccuracyM(pos.coords.accuracy != null ? Math.round(pos.coords.accuracy) : null);
      setGpsTimestamp(new Date(pos.timestamp || Date.now()).toLocaleTimeString());
      setGpsStatus('granted');
    } catch (err) {
      if (id !== locationRequest.current) return;
      setGpsStatus(err?.state || 'denied');
      setGpsError(err?.message || 'GPS unavailable. Call 112 directly or confirm a pin and landmark below.');
    }
  };

  // Sync live GPS if available, or auto-request device GPS when modal opens
  useEffect(() => {
    if (!isOpen) {
      if (countdownTimerRef.current) {
        clearInterval(countdownTimerRef.current);
        countdownTimerRef.current = null;
      }
      setCountdown(null);
      setCoords(null);
      setLocationSource('unset');
      setUserConfirmed(false);
      setNotifyContacts(false);
      setEnableLiveShare(false);
      setSosResult(null);
      setCopyFeedback('');
      setShareRevokeState('idle');
      return;
    }
    handleAcquireGPS();
    return () => { ++locationRequest.current; };
  }, [isOpen]);

  useEffect(() => {
    return () => {
      if (countdownTimerRef.current) clearInterval(countdownTimerRef.current);
    };
  }, []);

  if (!isOpen) return null;

  const isDemoMode = operatingMode !== 'live' || import.meta.env.VITE_AUTHORIZED_DISPATCH !== 'true';
  const hasLocationConfirmed = Boolean(
    coords && (locationSource === 'gps' || (locationSource === 'manual_area' && landmark.trim().length > 0))
  );

  const helplines = [
    { number: '112', title: lang === 'hi' ? 'राष्ट्रीय आपातकालीन सेवा' : 'National Emergency Support' },
    { number: '108', title: lang === 'hi' ? 'आपातकालीन एम्बुलेंस' : 'Emergency Medical Transport' },
    { number: '1078', title: lang === 'hi' ? 'NDRF आपदा हेल्पलाइन' : 'NDRF Disaster Helpline' },
    { number: '1070', title: lang === 'hi' ? 'राज्य आपदा राहत' : 'State Disaster Relief' },
  ];

  const hazardOptions = [
    { id: 'medical_emergency', label: lang === 'hi' ? 'चिकित्सा आपातकाल' : 'Medical Emergency', icon: HeartPulse, color: 'text-red-600' },
    { id: 'road_accident', label: lang === 'hi' ? 'सड़क दुर्घटना' : 'Road Accident', icon: Car, color: 'text-amber-600' },
    { id: 'trapped_in_flood', label: lang === 'hi' ? 'बाढ़ में फंसे' : 'Trapped in Flood', icon: Waves, color: 'text-[#F28C45]' },
    { id: 'fire_emergency', label: lang === 'hi' ? 'आग आपातकाल' : 'Fire Emergency', icon: Flame, color: 'text-orange-600' },
    { id: 'collapsed_structure', label: lang === 'hi' ? 'इमारत ढहना' : 'Collapsed Structure', icon: Activity, color: 'text-rose-700' },
    { id: 'other_emergency', label: lang === 'hi' ? 'अन्य आपातकाल' : 'Other Emergency', icon: AlertCircle, color: 'text-[#737373]' },
  ];

  const handleConfirmManualArea = (pin) => {
    ++locationRequest.current;
    setCoords(pin);
    setLocationSource('manual_area');
    setGpsAccuracyM(null);
    setGpsTimestamp(new Date().toLocaleTimeString());
    setGpsError('');
  };

  const handleCopyText = async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopyFeedback(t(lang, 'sos_copied'));
    } catch {
      setCopyFeedback(t(lang, 'sos_copy_failed'));
    }
    setTimeout(() => setCopyFeedback(''), 3000);
  };

  const handleStopSosShare = async (token) => {
    if (!token) return;
    setShareRevokeState('stopping');
    try {
      const res = await api.revokeFamilyShare(token);
      if (res?.revoked || res?.success) {
        setShareRevokeState('stopped');
      } else {
        setShareRevokeState('failed');
      }
    } catch {
      setShareRevokeState('failed');
    }
  };

  const executeSosSubmit = async () => {
    if (!coords || !userConfirmed) return;
    setIsSubmitting(true);
    setShareRevokeState('idle');
    try {
      const fullDesc = [
        landmark.trim() ? `Landmark: ${landmark.trim()}` : '',
        description.trim(),
        locationSource !== 'gps' ? '[Manual/Approximate area — GPS unavailable]' : '',
      ]
        .filter(Boolean)
        .join(' | ');

      const res = await api.sendCivilianSOS({
        region_id: regionId,
        lat: coords.lat,
        lon: coords.lon,
        hazard_type: selectedHazard,
        description: fullDesc,
        contact_phone: phoneNumber,
        disaster_type: disasterType,
        user_confirmed: true,
        gps_permission: locationSource === 'gps' ? gpsStatus : 'manual_unverified',
        emergency_contacts: notifyContacts ? contacts : [],
        enable_live_share: enableLiveShare && locationSource === 'gps',
      });
      setSosResult(res);
      const outcome = classifySosResult(res, { isDemoMode });
      if (outcome.sosId && res?.success !== false && outcome.kind !== 'demo_only') {
        onReportSubmitted();
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleStartCountdown = (e) => {
    e.preventDefault();
    if (isDemoMode) {
      setSosResult({ demo: true });
      return;
    }
    if (!userConfirmed || !coords) return;
    if (countdownTimerRef.current) clearInterval(countdownTimerRef.current);
    setCountdown(3);
    let remaining = 3;
    countdownTimerRef.current = setInterval(() => {
      remaining -= 1;
      if (remaining <= 0) {
        clearInterval(countdownTimerRef.current);
        countdownTimerRef.current = null;
        setCountdown(null);
        executeSosSubmit();
      } else {
        setCountdown(remaining);
      }
    }, 1000);
  };

  const handleCancelCountdown = () => {
    if (countdownTimerRef.current) {
      clearInterval(countdownTimerRef.current);
      countdownTimerRef.current = null;
    }
    setCountdown(null);
  };

  const handleResetAndClose = () => {
    handleCancelCountdown();
    setSosResult(null);
    setCopyFeedback('');
    setShareRevokeState('idle');
    onClose();
  };

  const outcome = sosResult ? classifySosResult(sosResult, { isDemoMode }) : null;
  const fallbackSmsText =
    sosResult?.offline_fallback?.sms_payload ||
    buildSosSmsPayload({
      lat: coords?.lat,
      lon: coords?.lon,
      hazardType: selectedHazard,
      landmark,
      sosId: outcome?.sosId || null,
      lang,
    });
  const smsHref = buildSmsHref(fallbackSmsText);
  const sosShareUrl = outcome?.shareToken
    ? buildFamilyShareUrl(window.location.origin, outcome.shareToken)
    : '';

  const outcomeBanner = (() => {
    if (!outcome) return null;
    switch (outcome.kind) {
      case 'demo_only':
        return {
          title: t(lang, 'sos_demo_result_title'),
          containerClass: 'bg-amber-50 border-amber-300 text-amber-950',
          iconClass: 'text-amber-700',
          isAck: false,
        };
      case 'saved_demo_cad':
        return {
          title: t(lang, 'sos_saved_demo_cad_title'),
          containerClass: 'bg-amber-50 border-amber-300 text-amber-950',
          iconClass: 'text-amber-700',
          isAck: false,
        };
      case 'offline_unconfirmed':
        return {
          title: t(lang, 'sos_offline_title'),
          containerClass: 'bg-red-50 border-red-300 text-red-900',
          iconClass: 'text-red-700',
          isAck: false,
        };
      case 'failed':
        return {
          title: t(lang, 'sos_failed_title'),
          containerClass: 'bg-red-50 border-red-300 text-red-900',
          iconClass: 'text-red-700',
          isAck: false,
        };
      case 'saved_pending_ack':
        return {
          title: t(lang, 'sos_pending_ack_title'),
          containerClass: 'bg-amber-50 border-amber-300 text-amber-950',
          iconClass: 'text-amber-700',
          isAck: false,
        };
      case 'cad_acknowledged':
        return {
          title: t(lang, 'sos_ack_title'),
          containerClass: 'bg-emerald-50 border-emerald-300 text-emerald-900',
          iconClass: 'text-emerald-700',
          isAck: true,
        };
      default:
        return {
          title: t(lang, 'sos_failed_title'),
          containerClass: 'bg-red-50 border-red-300 text-red-900',
          iconClass: 'text-red-700',
          isAck: false,
        };
    }
  })();

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-sm p-4">
      <div className="bg-white border border-[#F0E5DD] rounded-3xl max-w-lg w-full shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        <div className="raksha-peach-banner px-6 py-4 border-b border-[#F0E5DD] flex items-center justify-between gap-2">
          <div className="flex items-center space-x-3">
            <div className="w-9 h-9 rounded-xl bg-red-600 flex items-center justify-center text-white shadow-sm shrink-0">
              <ShieldAlert className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="font-display font-extrabold text-base text-[#202124]">
                  {t(lang, 'sos_title')}
                </h3>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                    isDemoMode ? 'bg-amber-100 text-amber-900 border border-amber-300' : 'bg-emerald-100 text-emerald-800'
                  }`}
                >
                  {isDemoMode ? t(lang, 'sos_demo_badge') : t(lang, 'sos_operational_badge')}
                </span>
              </div>
              <p className="text-xs text-[#737373]">
                {isDemoMode ? t(lang, 'sos_demo_subtitle') : t(lang, 'sos_live_subtitle')}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleResetAndClose}
            aria-label={t(lang, 'sos_close')}
            className="w-8 h-8 rounded-full bg-white border border-[#F0E5DD] hover:bg-[#FFF9F5] flex items-center justify-center text-[#737373] shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-4 text-[#202124]">
          {/* Always-visible 112 & 108 primary emergency buttons in every SOS state */}
          <a
            href="tel:112"
            className="w-full py-3 px-4 rounded-2xl bg-red-600 hover:bg-red-700 text-white font-extrabold text-sm flex items-center justify-center gap-2 shadow-sm transition"
          >
            <PhoneCall className="w-4 h-4" />
            <span>{t(lang, 'sos_call_112')}</span>
          </a>

          {/* Quick Dial Helplines — Always accessible without GPS or form */}
          <div className="grid grid-cols-2 gap-2.5">
            {helplines.map((h) => (
              <a
                key={h.number}
                href={`tel:${h.number}`}
                className="p-2.5 rounded-2xl bg-[#FFF9F5] border border-[#F0E5DD] hover:border-red-300 transition block text-left group"
              >
                <div className="flex items-center justify-between">
                  <span className="text-base font-extrabold font-mono text-red-600">{h.number}</span>
                  <PhoneCall className="w-3.5 h-3.5 text-[#737373] group-hover:text-red-600" />
                </div>
                <div className="text-[11px] font-medium text-[#737373] mt-0.5">{h.title}</div>
              </a>
            ))}
          </div>

          {outcome && outcomeBanner ? (
            <div className={`p-4 rounded-2xl border space-y-3 text-xs ${outcomeBanner.containerClass}`}>
              <div role="alert" className="flex items-start gap-2 font-bold text-sm">
                {outcomeBanner.isAck ? (
                  <CheckCircle2 className={`w-5 h-5 shrink-0 mt-0.5 ${outcomeBanner.iconClass}`} />
                ) : (
                  <AlertCircle className={`w-5 h-5 shrink-0 mt-0.5 ${outcomeBanner.iconClass}`} />
                )}
                <span>{outcomeBanner.title}</span>
              </div>

              {outcome.sosId && (
                <div className="text-[#202124] space-y-1">
                  <div>
                    {lang === 'hi' ? 'संदर्भ आईडी:' : 'Reference ID:'}{' '}
                    <b className="font-mono">{outcome.sosId}</b>
                  </div>
                  {outcome.kind === 'saved_demo_cad' && (
                    <div className="text-amber-900 font-semibold">
                      {t(lang, 'sos_demo_result_title')}
                    </div>
                  )}
                </div>
              )}

              {coords && (
                <div className="text-[#202124]">
                  {lang === 'hi' ? 'स्थान' : 'Location'} ({locationSource === 'gps' ? 'GPS' : lang === 'hi' ? 'मैन्युअल पिन' : 'Manual Area'}):{' '}
                  <span className="font-mono">{coords.lat.toFixed(5)}, {coords.lon.toFixed(5)}</span>
                </div>
              )}

              <div className="text-[11px] font-semibold text-[#202124] bg-white/80 border border-[#F0E5DD] rounded-xl p-2.5">
                {t(lang, 'sos_no_sms_warning')}
              </div>

              {/* Manual SMS fallback — always available on demo, offline, failure, or pending */}
              {fallbackSmsText && (
                <div className="p-3 rounded-xl bg-white border border-[#F0E5DD] space-y-2 text-[11px] text-[#737373]">
                  <div className="font-mono text-[#202124] break-words">{fallbackSmsText}</div>
                  <div className="flex flex-wrap gap-2">
                    <a
                      href={smsHref}
                      className="px-3 py-1.5 rounded-lg bg-[#202124] text-white font-bold inline-flex items-center gap-1.5"
                    >
                      <MessageSquare className="w-3.5 h-3.5" />
                      <span>{t(lang, 'sos_open_sms')}</span>
                    </a>
                    <button
                      type="button"
                      onClick={() => handleCopyText(fallbackSmsText)}
                      className="px-3 py-1.5 rounded-lg bg-[#FFF9F5] border border-[#F0E5DD] text-[#202124] font-bold inline-flex items-center gap-1.5"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      <span>{copyFeedback || t(lang, 'sos_copy_sms')}</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Optional live share link created with SOS — includes expiry note & Stop button */}
              {sosShareUrl && (
                <div className="p-3 rounded-xl bg-white border border-[#F0E5DD] space-y-2 text-[11px]">
                  <div className="flex items-center gap-1.5 font-bold text-[#E87532]">
                    <Share2 className="w-3.5 h-3.5" />
                    <span>{t(lang, 'sos_share_token_label')}</span>
                  </div>
                  <div className="text-[#737373]">{t(lang, 'sos_share_consent_note')}</div>
                  <input
                    aria-label={t(lang, 'sos_share_token_label')}
                    readOnly
                    value={sosShareUrl}
                    onFocus={(e) => e.target.select()}
                    className="w-full px-2 py-1 rounded-lg bg-[#FFF9F5] border border-[#F0E5DD] font-mono text-[11px] text-[#202124]"
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleCopyText(sosShareUrl)}
                      className="px-2.5 py-1 rounded-lg bg-[#FFF9F5] border border-[#F0E5DD] font-bold text-[#202124]"
                    >
                      {t(lang, 'sos_copy_sms').replace('SMS Text', 'Link').replace('SMS टेक्स्ट', 'लिंक')}
                    </button>
                    {shareRevokeState === 'stopped' ? (
                      <span className="font-bold text-emerald-700">{t(lang, 'sos_share_stopped')}</span>
                    ) : (
                      <button
                        type="button"
                        disabled={shareRevokeState === 'stopping'}
                        onClick={() => handleStopSosShare(outcome.shareToken)}
                        className="px-2.5 py-1 rounded-lg bg-red-600 text-white font-bold disabled:opacity-50"
                      >
                        {t(lang, 'sos_stop_share')}
                      </button>
                    )}
                  </div>
                  {shareRevokeState === 'failed' && (
                    <div className="text-red-700 font-semibold">{t(lang, 'sos_share_stop_failed')}</div>
                  )}
                </div>
              )}

              <div className="flex flex-wrap gap-2">
                <a
                  href="tel:108"
                  className="flex-1 py-2.5 px-3 rounded-xl bg-white border border-red-200 text-red-700 font-bold text-center inline-flex items-center justify-center gap-1.5"
                >
                  <PhoneCall className="w-3.5 h-3.5" />
                  <span>{t(lang, 'sos_call_108')}</span>
                </a>
                <button
                  type="button"
                  onClick={handleResetAndClose}
                  className="flex-1 py-2.5 px-3 rounded-xl bg-[#202124] text-white font-bold"
                >
                  {t(lang, 'sos_close')}
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleStartCountdown} className="space-y-3.5 border-t border-[#F0E5DD] pt-4 text-xs">
              {isDemoMode && (
                <div role="note" className="p-3 rounded-2xl bg-amber-50 border border-amber-300 text-amber-950 font-semibold text-[11px]">
                  {t(lang, 'sos_demo_subtitle')}
                </div>
              )}

              {/* GPS Permission & Accuracy */}
              <div className="p-3 rounded-2xl bg-[#FFF9F5] border border-[#F0E5DD] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="font-bold text-[#202124] flex items-center gap-1.5">
                      <span>
                        {locationSource === 'gps'
                          ? lang === 'hi' ? 'डिवाइस GPS प्राप्त' : 'Device GPS Confirmed'
                          : locationSource === 'manual_area'
                          ? lang === 'hi' ? 'मैन्युअल चुना गया पिन' : 'Manually selected pin'
                          : `GPS (${gpsStatus.toUpperCase()})`}
                      </span>
                    </div>
                    {coords ? (
                      <div className="font-mono text-[11px] text-[#737373] flex flex-wrap items-center gap-2 mt-0.5">
                        <span>{coords.lat.toFixed(5)}, {coords.lon.toFixed(5)}</span>
                        {gpsAccuracyM != null && <span>• ±{gpsAccuracyM} m</span>}
                        {gpsTimestamp && (
                          <span className="inline-flex items-center gap-0.5">
                            <Clock className="w-3 h-3" /> {gpsTimestamp}
                          </span>
                        )}
                      </div>
                    ) : (
                      <div className="text-[11px] text-amber-800 mt-0.5">
                        {lang === 'hi'
                          ? 'अभी GPS निर्देशांक नहीं हैं। पुनः प्रयास करें या नीचे लैंडमार्क चुनें।'
                          : 'No GPS coordinates yet. Tap Retry GPS or confirm a landmark below.'}
                      </div>
                    )}
                    {gpsError && <div className="text-[10px] text-red-600 mt-0.5">{gpsError}</div>}
                  </div>
                  <button
                    type="button"
                    onClick={handleAcquireGPS}
                    className="px-3 py-1.5 rounded-xl bg-[#FCE9DD] hover:bg-[#F6B17A]/40 text-[#E87532] font-bold flex items-center gap-1 shrink-0"
                  >
                    <MapPin className="w-3.5 h-3.5" /> {gpsStatus === 'requesting' ? '...' : lang === 'hi' ? 'GPS पुनः लें' : 'Retry GPS'}
                  </button>
                </div>

                {locationSource !== 'gps' && (
                  <div className="pt-2 border-t border-[#F0E5DD] space-y-2">
                    <input
                      type="text"
                      value={landmark}
                      onChange={(e) => setLandmark(e.target.value)}
                      placeholder={
                        lang === 'hi'
                          ? 'सटीक लैंडमार्क, सड़क या भवन का नाम लिखें *'
                          : 'Enter exact landmark, street, or house/building name *'
                      }
                      className="w-full px-3 py-2 rounded-xl bg-white border border-[#F0E5DD] text-[#202124] outline-none focus:border-[#F28C45]"
                    />
                    <PinPicker center={regionCenter} onConfirm={handleConfirmManualArea} />
                  </div>
                )}
              </div>

              {/* Emergency Category */}
              <div className="grid grid-cols-2 gap-2">
                {hazardOptions.map((opt) => {
                  const Icon = opt.icon;
                  return (
                    <button
                      type="button"
                      key={opt.id}
                      onClick={() => setSelectedHazard(opt.id)}
                      className={`p-2.5 rounded-xl border text-left flex items-center gap-2 ${
                        selectedHazard === opt.id
                          ? 'bg-[#FCE9DD] border-[#F28C45] text-[#202124]'
                          : 'bg-[#FFF9F5] border-[#F0E5DD] text-[#737373]'
                      }`}
                    >
                      <Icon className={`w-4 h-4 shrink-0 ${opt.color}`} />
                      <span className="font-semibold leading-tight">{opt.label}</span>
                    </button>
                  );
                })}
              </div>

              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={
                  lang === 'hi'
                    ? 'अतिरिक्त विवरण (वैकल्पिक: घायल लोग, खतरा...)'
                    : 'Optional situation details (people trapped, injuries...)'
                }
                className="w-full px-3.5 py-2 rounded-xl bg-[#FFF9F5] border border-[#F0E5DD] text-[#202124] outline-none focus:border-[#F28C45]"
              />

              <input
                type="tel"
                value={phoneNumber}
                onChange={(e) => setPhoneNumber(e.target.value)}
                placeholder={
                  lang === 'hi'
                    ? 'कॉलबैक के लिए आपका मोबाइल नंबर (+91) (वैकल्पिक)'
                    : 'Your mobile number (+91) for callback (optional)'
                }
                className="w-full px-3.5 py-2 rounded-xl bg-[#FFF9F5] border border-[#F0E5DD] text-[#202124] outline-none focus:border-[#F28C45]"
              />

              {/* Saved Emergency Contacts (managed in Profile) */}
              <div className="p-3 rounded-2xl bg-[#FFF9F5] border border-[#F0E5DD] space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-[#202124]">
                    {lang === 'hi' ? `सहेजे गए संपर्क (${contacts.length})` : `Saved Trusted Contacts (${contacts.length})`}
                  </span>
                  <span className="text-[10px] text-[#737373]">
                    {lang === 'hi' ? 'प्रोफ़ाइल में बदलें' : 'Manage in Profile'}
                  </span>
                </div>
                {contacts.length > 0 ? (
                  <>
                    <label className="flex items-start gap-2 text-[#202124] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={notifyContacts}
                        onChange={(e) => setNotifyContacts(e.target.checked)}
                        className="accent-[#F28C45] mt-0.5"
                      />
                      <span>{t(lang, 'sos_contacts_checkbox')}</span>
                    </label>
                    <div className="flex flex-wrap gap-1">
                      {contacts.map((c, idx) => (
                        <span key={idx} className="px-2 py-0.5 rounded-full bg-white border border-[#F0E5DD] text-[10px] text-[#202124]">
                          {c.name}
                        </span>
                      ))}
                    </div>
                  </>
                ) : (
                  <p className="text-[11px] text-[#737373]">
                    {lang === 'hi'
                      ? 'अभी कोई संपर्क सहेजा नहीं गया है। प्रोफ़ाइल में जोड़ सकते हैं।'
                      : 'No saved contacts yet. You can add trusted contacts in Profile settings anytime.'}
                  </p>
                )}
              </div>

              {!isDemoMode && locationSource === 'gps' && (
                <label className="flex items-start gap-2 text-[#737373] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={enableLiveShare}
                    onChange={(e) => setEnableLiveShare(e.target.checked)}
                    className="accent-[#F28C45] mt-0.5"
                  />
                  <span>{t(lang, 'sos_live_share_checkbox')}</span>
                </label>
              )}

              <label className="flex items-center gap-2 p-3 rounded-xl bg-red-50 border border-red-200 text-red-800 cursor-pointer font-semibold">
                <input
                  type="checkbox"
                  checked={userConfirmed}
                  onChange={(e) => setUserConfirmed(e.target.checked)}
                  className="accent-red-600"
                />
                <span>{isDemoMode ? t(lang, 'sos_confirm_demo') : t(lang, 'sos_confirm_live')}</span>
              </label>

              {countdown !== null ? (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleCancelCountdown}
                    className="flex-1 py-3 px-4 rounded-xl bg-[#202124] hover:bg-black text-white font-bold transition"
                  >
                    {t(lang, 'sos_cancel_countdown')} ({countdown}s)
                  </button>
                </div>
              ) : (
                <button
                  type="submit"
                  disabled={isSubmitting || !userConfirmed || (!isDemoMode && !hasLocationConfirmed)}
                  className="w-full py-3 px-4 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-40 text-white font-bold flex items-center justify-center gap-2 transition"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>
                    {isDemoMode
                      ? t(lang, 'sos_submit_demo')
                      : isSubmitting
                      ? t(lang, 'sos_submitting')
                      : t(lang, 'sos_submit_live')}
                  </span>
                </button>
              )}
            </form>
          )}
        </div>
      </div>
    </div>
  );
}

import { CITY_PRESETS } from '../api/embeddedEngine';
import {officialLogin} from '../api/accounts';
import {forward,practiceRows,displayRow} from '../api/reportBridge';
import {nextRole} from '../api/workflow.mjs';
import PinPicker from './PinPicker';
import React, { useState, useEffect, useRef } from 'react';
import {
  Camera,
  Mic,
  Square,
  MapPin,
  Crosshair,
  Send,
  CheckCircle2,
  Clock,
  AlertTriangle,
  CloudOff,
  RefreshCw,
} from 'lucide-react';
import { api } from '../api/client';
import { getDevicePosition } from '../api/geolocation';
import { t } from '../api/i18n';
import {
  parseWaterDepthCm,
  formatWaterDepthDisplay,
  extractBackendReportId,
} from '../api/reportPayload.mjs';
import {
  classifyTimelineError,
  getRoleLabel,
  getStageLabel,
  isOwnReport,
  sanitizeCitizenTimeline,
} from '../api/reportTimeline.mjs';

/**
 * Citizen & Field Report Center (#/reports)
 * Fixes Issue 18 (plain object payload so reports actually save & show as pending verification + form reset),
 * Issue 19 (requires explicit GPS / pin or explicit approximate location choice),
 * Issue 32 (honest offline queue per-item statuses, auto-sync on online, manual Sync now).
 */
export default function MyReportsView({
  onSelectCity,
  currentUser = null,
  lang = 'en',
  currentCityId = null,
  selectedState = '',
  selectedDistrict = '',
  disasterType = 'flood',
  incidents = [],
  mapCenter = null,
  onRefreshIncidents = () => {},
}) {
  const [hazardType, setHazardType] = useState('waterlogging');
  const [waterDepthCm, setWaterDepthCm] = useState('');
  const [roadCondition, setRoadCondition] = useState(''); // 'completely_blocked' | 'partially_blocked' | 'difficult_to_pass' | 'not_sure'
  const [landmarkText, setLandmarkText] = useState('');
  const [notes, setNotes] = useState('');
  const [coords, setCoords] = useState(null);
  const [locationSource, setLocationSource] = useState('unset'); // 'unset' | 'gps' | 'approximate'
  const [gpsMsg, setGpsMsg] = useState('');
  const [photoFile, setPhotoFile] = useState(null);
  const [voiceBlob, setVoiceBlob] = useState(null);
  const [isRecording, setIsRecording] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [serverWaking, setServerWaking] = useState(false);
  const [timelineWaking, setTimelineWaking] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const draftClientReportIdRef = useRef(null);
  const [reports, setReports] = useState([]);
  const [offlineQueue, setOfflineQueue] = useState(() => api.getOfflineFieldReports());
  const [syncingQueue, setSyncingQueue] = useState(false);
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const recorderRef = useRef(null);

  const [destination,setDestination]=useState(officialLogin?'official':'checking');
  const [tracked,setTracked]=useState([]);
  const [teamName,setTeamName]=useState('');
  const generation=useRef(0);
  const refreshQueue=async()=>{
    if(officialLogin)return;
    const version=++generation.current;
    let team;
    try{team=await api.workspace({op:'get'});}
    catch(e){if(e.status!==401){if(version===generation.current){setDestination('error');setTracked([]);}return;}}
    if(version!==generation.current)return;
    if(team?.state==='active'){
      setTeamName(team.name);
      setDestination(['citizen','driver','company_admin'].includes(team.role)?'team':'staff');
      setTracked(team.reports.filter(c=>c.mine&&c.id.startsWith('FREP-')));
    }else if(team?.state==='relogin'){
      setDestination('staff');setTracked([]);
    }else{
      setDestination('practice');
      try{setTracked(practiceRows());}catch{setDestination('error');}
    }
  };
  useEffect(()=>{
    if(officialLogin)return;
    const update=()=>{if(!document.hidden)refreshQueue();};
    const timer=setInterval(update,20000);
    window.addEventListener('focus',update);window.addEventListener('storage',update);
    return ()=>{clearInterval(timer);window.removeEventListener('focus',update);window.removeEventListener('storage',update);};
  },[]);
  const routeReport=async(r,photo,voice)=>{
    const team=destination==='team';
    try{
      const result=await forward(r,team,photo,voice);
      ++generation.current;setTracked(result);setLookup(r.id||result[0]?.id||'');
      setFeedback({ok:true,text:(r.id||result[0].id)+' · Sent to Field Crew · '+(team?teamName:'Practice on this browser')});
    }catch(err){
      throw Error(err.status?'Team submission not confirmed. Refresh and check before retrying.':err.message);
    }
  };
  const [lookup,setLookup]=useState(()=>new URLSearchParams(location.search).get('report')||'');
  const [notice,setNotice]=useState('');
  const [ownIds, setOwnIds] = useState(() => new Set());
  const [activeTimeline, setActiveTimeline] = useState(null);
  const [timelineLoading, setTimelineLoading] = useState(false);
  const [timelineError, setTimelineError] = useState(null);
  const timelineAbortRef = useRef(null);
  const requestNumber=useRef(0);
  const viewerUserId = currentUser?.user_id || api.getSession()?.user?.user_id || null;
  const visibleReports = officialLogin
    ? reports.filter((r) => isOwnReport(r, viewerUserId, ownIds))
    : reports;
  const combined=[...tracked.map(displayRow),...visibleReports.filter(r=>!tracked.some(c=>c.id===r.id))]
    .filter(r=>!lookup.trim()||String(r.id).toLowerCase().includes(lookup.trim().toLowerCase()));

  useEffect(() => () => {
    if (timelineAbortRef.current) timelineAbortRef.current.abort();
  }, []);

  const timelineErrorText = (code) => {
    const map = {
      unauthorized: 'timeline_err_401',
      forbidden: 'timeline_err_403',
      not_found: 'timeline_err_404',
      server_error: 'timeline_err_server',
      invalid_payload: 'timeline_err_invalid',
      disabled: 'timeline_err_disabled',
    };
    return t(lang, map[code] || 'timeline_err_network');
  };

  const handleTrackTimeline = async (reportId) => {
    const cleanId = String(reportId || '').trim();
    if (!cleanId) return;
    if (timelineAbortRef.current) {
      timelineAbortRef.current.abort();
      timelineAbortRef.current = null;
    }
    if (!officialLogin) {
      setActiveTimeline(null);
      setTimelineError('disabled');
      return;
    }
    if (!viewerUserId) {
      setActiveTimeline(null);
      setTimelineError('unauthorized');
      return;
    }
    const controller = new AbortController();
    timelineAbortRef.current = controller;
    setTimelineLoading(true);
    setTimelineError(null);
    setActiveTimeline(null);
    try {
      const raw = await api.getReportTimeline(cleanId, {
        signal: controller.signal,
        onSlowRequest: (slow) => {
          if (!controller.signal.aborted) setTimelineWaking(slow);
        },
      });
      if (controller.signal.aborted) return;
      const sanitized = sanitizeCitizenTimeline(raw);
      if (!sanitized) {
        setTimelineError('invalid_payload');
      } else {
        setActiveTimeline(sanitized);
      }
    } catch (err) {
      if (controller.signal.aborted || err?.name === 'AbortError') return;
      const kind = classifyTimelineError(err);
      if (kind !== 'aborted') setTimelineError(kind);
    } finally {
      if (!controller.signal.aborted) {
        setTimelineLoading(false);
        setTimelineWaking(false);
      }
    }
  };
  const loadReports = async () => {
    refreshQueue();
    const number=++requestNumber.current;
    setNotice('Loading community reports…');
    setReports([]);
    try {
      const list = await api.getFieldReports(currentCityId,null,true);
      if(number!==requestNumber.current)return;
      setReports(Array.isArray(list)?list:[]);
      setNotice('');
    } catch {
      if(number!==requestNumber.current)return;
      setNotice('Community service unavailable. Use Refresh to retry.');
    }
    setOfflineQueue(api.getOfflineFieldReports());
  };

  useEffect(() => {
    loadReports();
    return ()=>{++requestNumber.current;};
  }, [currentCityId]);

  useEffect(() => {
    const onOnline = async () => {
      setIsOnline(true);
      if (api.getOfflineFieldReports().length > 0) {
        setSyncingQueue(true);
        const res = await api.syncOfflineFieldReports();
        setOfflineQueue(api.getOfflineFieldReports());
        setSyncingQueue(false);
        if (res.synced > 0) {
          setFeedback({ ok: true, text: `Reconnected: auto-synced ${res.synced} queued report(s).` });
          await Promise.all([loadReports(), onRefreshIncidents()]);
        }
      }
    };
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const locationRequest = useRef(0);
  const handleLockGps = async () => {
    const id = ++locationRequest.current;
    setCoords(null);
    setLocationSource('unset');
    setGpsMsg('Acquiring GPS fix...');
    try {
      const { pos, mode } = await getDevicePosition();
      if (id !== locationRequest.current) return;
      setCoords({ lat: pos.coords.latitude, lon: pos.coords.longitude });
      setLocationSource('gps');
      setGpsMsg(
        `GPS locked (${mode === 'network_fallback' ? 'Wi-Fi/Network' : 'High Accuracy'}): ${pos.coords.latitude.toFixed(5)}, ${pos.coords.longitude.toFixed(5)}`
      );
    } catch (err) {
      if (id !== locationRequest.current) return;
      setGpsMsg(err.message || 'GPS unavailable. Tap "Drop pin on map" or retry outdoors.');
    }
  };

  const toggleVoice = async () => {
    if (isRecording && recorderRef.current) {
      recorderRef.current.stop();
      setIsRecording(false);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      const chunks = [];
      rec.ondataavailable = (e) => chunks.push(e.data);
      rec.onstop = () => {
        setVoiceBlob(new Blob(chunks, { type: 'audio/webm' }));
        stream.getTracks().forEach((tTrack) => tTrack.stop());
      };
      recorderRef.current = rec;
      rec.start();
      setIsRecording(true);
    } catch {
      setFeedback({ ok: false, text: 'Microphone permission denied or unavailable.' });
    }
  };

  const isWaterHazard = hazardType === 'flooded_road' || hazardType === 'waterlogging';
  const parsedDepth = !isWaterHazard ? null : parseWaterDepthCm(waterDepthCm);
  const isDepthValid = !isWaterHazard || parsedDepth === null || !Number.isNaN(parsedDepth);
  const CONDITION_TO_SEVERITY = {
    completely_blocked: 5,
    partially_blocked: 4,
    difficult_to_pass: 3,
    not_sure: 2,
  };
  const isConditionValid = Boolean(roadCondition && CONDITION_TO_SEVERITY[roadCondition]);
  const hasValidLocation =
    locationSource !== 'unset' &&
    coords &&
    Number.isFinite(Number(coords.lat)) &&
    Number.isFinite(Number(coords.lon));
  const canSubmitReport = hasValidLocation && isDepthValid && isConditionValid;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!canSubmitReport) {
      setFeedback({
        ok: false,
        text: !hasValidLocation
          ? 'Location required: tap "Use Current GPS" or "Drop pin on map".'
          : !isDepthValid
          ? 'Enter a valid water depth (0–300 cm) or leave Unknown.'
          : 'Select a Road Condition before submitting.',
      });
      return;
    }
    setSubmitting(true);
    setFeedback(null);
    try {
      const hazardLabel = (hazardType || 'waterlogging').replace(/_/g, ' ');
      const sevNum = CONDITION_TO_SEVERITY[roadCondition] || 3;
      const areaLabel = [selectedDistrict, selectedState].filter(Boolean).join(', ');
      const descParts = [
        landmarkText.trim() ? `Location/Landmark: ${landmarkText.trim()}` : '',
        notes.trim() || `${hazardLabel} (${roadCondition.replace(/_/g, ' ')})${areaLabel ? ` in ${areaLabel}` : ''}`,
      ].filter(Boolean);
      // Reuse the same client_report_id on retry so Render slow responses never create duplicates.
      if (!draftClientReportIdRef.current) {
        draftClientReportIdRef.current = `REP-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      }
      const payloadObj = {
        client_report_id: draftClientReportIdRef.current,
        region_id: currentCityId || undefined,
        report_type: 'citizen_observation',
        hazard_type: hazardType,
        title: `${hazardLabel.charAt(0).toUpperCase() + hazardLabel.slice(1)}${isWaterHazard && parsedDepth != null ? ` (${parsedDepth} cm)` : ''}`,
        district: selectedDistrict || undefined,
        // Keep unknown/blank water depth as null — NEVER substitute 0 cm.
        water_depth_cm: parsedDepth,
        vehicle_accessibility: sevNum >= 4 ? 'impassable' : 'passable_with_caution',
        severity: sevNum,
        road_condition: roadCondition,
        lat: coords.lat,
        lon: coords.lon,
        location_source: locationSource,
        description: descParts.join(' — '),
        reported_at: new Date().toISOString(),
      };

      if (!officialLogin) {
        if (!['team', 'practice'].includes(destination)) {
          throw Error('Verified backend login is disabled. Check VITE_VERIFIED_LOGIN and VITE_API_BASE_URL.');
        }
        await routeReport(payloadObj, photoFile, voiceBlob);
      } else {
        const res = await api.submitFieldReport(payloadObj, photoFile, voiceBlob, {
          onSlowRequest: (slow) => setServerWaking(slow),
        });
        setOfflineQueue(api.getOfflineFieldReports());
        const backendId = extractBackendReportId(res);
        if (!backendId) {
          throw new Error('Backend did not return a report ID. Submission NOT confirmed.');
        }
        const createdRep = {
          ...(res.report || {}),
          id: backendId,
          ...payloadObj,
          notes: payloadObj.description,
          verification_status: res.report?.verification_status || 'pending',
          created_at: res.report?.created_at || payloadObj.reported_at,
        };
        setOwnIds((prev) => {
          const next = new Set(prev);
          next.add(backendId);
          return next;
        });
        setReports((prev) => [createdRep, ...prev.filter((x) => x.id !== createdRep.id)]);
        setFeedback({
          ok: true,
          text: `Report saved on backend (ID: ${backendId}). Status: pending verification.`,
        });
      }
      // Reset form and idempotency key on confirmed success to prevent duplicate submissions
      draftClientReportIdRef.current = null;
      setNotes('');
      setLandmarkText('');
      setPhotoFile(null);
      setVoiceBlob(null);
      setWaterDepthCm('');
      setRoadCondition('');
      if(officialLogin)await onRefreshIncidents();
    } catch (err) {
      setFeedback({ ok: false, text: err.message || 'Could not submit report.' });
    } finally {
      setSubmitting(false);
      setServerWaking(false);
    }
  };

  const handleSyncOffline = async () => {
    setSyncingQueue(true);
    const res = await api.syncOfflineFieldReports();
    setOfflineQueue(api.getOfflineFieldReports());
    setSyncingQueue(false);
    if (res.offline) {
      setFeedback({
        ok: false,
        text: `Backend server unreachable — ${res.remaining} report(s) remain safely queued locally and will sync when server is online.`,
      });
    } else {
      setFeedback({
        ok: res.remaining === 0,
        text: `Synced ${res.synced} report(s). Remaining in queue: ${res.remaining}.`,
      });
    }
    await Promise.all([loadReports(), onRefreshIncidents()]);
  };

  return (
    <div className="flex-1 overflow-y-auto bg-[#FFF9F5] pb-24 md:pb-12">
      <div className="raksha-peach-banner px-4 sm:px-6 py-6 border-b border-[#F0E5DD]">
        <div className="max-w-4xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div>
            <a href="#/business" className="underline font-bold text-orange-900">Team workspace →</a>
            <h1 className="font-display text-2xl font-extrabold text-[#202124]">{t(lang, 'reports_title')}</h1>
            <p className="text-sm text-[#737373] mt-0.5">
              Report flooded roads, blockages or debris{selectedDistrict ? ` in ${selectedDistrict}` : ''}. Follow Field Crew and Dispatcher updates below.
            </p>
          </div>
          {offlineQueue.filter((q) => q.sync_status !== 'rejected').length > 0 && (
            <button
              type="button"
              disabled={syncingQueue}
              onClick={handleSyncOffline}
              className="px-3.5 py-2 rounded-xl bg-white border border-[#F6B17A] text-[#E87532] text-xs font-bold flex items-center gap-1.5 shadow-sm"
            >
              {!isOnline ? <CloudOff className="w-4 h-4" /> : <RefreshCw className={`w-4 h-4 ${syncingQueue ? 'animate-spin' : ''}`} />}
              <span>
                {syncingQueue
                  ? 'Syncing...'
                  : `Sync now (${offlineQueue.filter((q) => q.sync_status !== 'rejected').length})`}
              </span>
            </button>
          )}
        </div>
      </div>

      <div className="max-w-4xl mx-auto px-4 sm:px-6 py-6 grid grid-cols-1 lg:grid-cols-12 gap-6">
        <form onSubmit={handleSubmit} className="lg:col-span-6 raksha-card p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-base font-extrabold text-[#202124]">Submit a New Hazard Report</h2>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase border ${
                officialLogin
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                  : 'bg-amber-100 text-amber-950 border-amber-400'
              }`}
            >
              {officialLogin
                ? lang === 'hi' ? 'लाइव बैकएंड' : 'LIVE BACKEND'
                : lang === 'hi' ? 'DEMO अभ्यास (बैकएंड पर नहीं जाएगा)' : 'DEMO PRACTICE (not sent to backend)'}
            </span>
          </div>

          {serverWaking && (
            <div role="status" className="p-3 rounded-2xl text-xs font-semibold flex items-center gap-2 border bg-amber-50 border-amber-300 text-amber-950">
              <RefreshCw className="w-4 h-4 shrink-0 animate-spin text-amber-700" />
              <span>{t(lang, 'server_waking_up')}</span>
            </div>
          )}

          {feedback && (
            <div
              className={`p-3 rounded-2xl text-xs font-semibold flex items-center gap-2 border ${
                feedback.ok
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-red-50 border-red-200 text-red-700'
              }`}
            >
              {feedback.ok ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertTriangle className="w-4 h-4 shrink-0" />}
              <span>{feedback.text}</span>
            </div>
          )}

          <div>
            <label className="block text-xs font-bold text-[#202124] mb-1.5">Step 1 — What happened?</label>
            <select
              value={hazardType}
              onChange={(e) => setHazardType(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-2xl bg-[#FFF9F5] border border-[#F0E5DD] text-sm text-[#202124] outline-none focus:border-[#F28C45]"
            >
              <option value="waterlogging">Waterlogging</option>
              <option value="flooded_road">Flooded Road</option>
              <option value="road_closed">Road Closed</option>
              <option value="pothole">Pothole / Deep Pit</option>
              <option value="damaged_bridge">Damaged Bridge</option>
              <option value="debris">Fallen Tree / Debris</option>
              <option value="road_accident">Road Accident</option>
              <option value="landslide">Landslide</option>
              <option value="fallen_electric_wire">Fallen Electric Wire</option>
              <option value="fire">Fire</option>
              <option value={disasterType || 'other'}>Other</option>
            </select>
          </div>

          {/* Step 2: Location */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-bold text-[#202124]">Step 2 — Location</label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleLockGps}
                  className="text-xs font-bold text-[#E87532] flex items-center gap-1 hover:underline"
                >
                  <Crosshair className="w-3.5 h-3.5" />
                  <span>Use Current GPS</span>
                </button>
                <PinPicker center={mapCenter} onConfirm={pin => {
                  ++locationRequest.current;
                  setCoords(pin);
                  setLocationSource('approximate');
                  setGpsMsg(`Manual pin (${pin.lat.toFixed(5)}, ${pin.lon.toFixed(5)})`);
                }} />
              </div>
            </div>
            <input
              type="text"
              value={landmarkText}
              onChange={(e) => setLandmarkText(e.target.value)}
              placeholder="Enter road or nearby landmark (optional)"
              className="w-full px-3.5 py-2 rounded-2xl bg-[#FFF9F5] border border-[#F0E5DD] text-xs text-[#202124] outline-none focus:border-[#F28C45]"
            />
            <div
              className={`px-3.5 py-2.5 rounded-2xl border text-xs flex items-center justify-between gap-2 ${
                hasValidLocation
                  ? 'bg-[#FFF9F5] border-[#F0E5DD] text-[#737373]'
                  : 'bg-amber-50/70 border-amber-300 text-amber-900'
              }`}
            >
              <span className="flex items-center gap-2 min-w-0">
                <MapPin className="w-4 h-4 text-[#F28C45] shrink-0" />
                <span className="truncate">
                  {gpsMsg || 'No location selected yet — tap Use Current GPS or Drop pin on map.'}
                </span>
              </span>
              {locationSource !== 'unset' && (
                <span className="px-2 py-0.5 rounded-full bg-[#FCE9DD] text-[#E87532] text-[10px] font-bold uppercase shrink-0">
                  {locationSource}
                </span>
              )}
            </div>
          </div>

          {/* Step 3: Road Condition */}
          <div className="space-y-2">
            <label className="block text-xs font-bold text-[#202124]">Step 3 — Road Condition *</label>
            <div className="grid grid-cols-2 gap-2">
              {[
                { id: 'completely_blocked', label: 'Completely Blocked' },
                { id: 'partially_blocked', label: 'Partially Blocked' },
                { id: 'difficult_to_pass', label: 'Difficult to Pass' },
                { id: 'not_sure', label: 'Not Sure' },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setRoadCondition(opt.id)}
                  className={`px-3 py-2.5 rounded-xl border text-xs font-bold text-left transition ${
                    roadCondition === opt.id
                      ? 'bg-[#FCE9DD] border-[#F28C45] text-[#202124]'
                      : 'bg-[#FFF9F5] border-[#F0E5DD] text-[#737373] hover:text-[#202124]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {isWaterHazard && (
            <div>
              <label className="block text-xs font-bold text-[#202124] mb-1.5">
                Water Depth (cm, optional)
              </label>
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  min="0"
                  max="300"
                  placeholder="Unknown"
                  value={waterDepthCm === 'unknown' ? '' : waterDepthCm}
                  onChange={(e) => setWaterDepthCm(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-2xl bg-[#FFF9F5] border border-[#F0E5DD] text-sm text-[#202124] outline-none focus:border-[#F28C45]"
                />
                <button
                  type="button"
                  onClick={() => setWaterDepthCm('')}
                  className="px-2.5 py-2 rounded-xl bg-[#FFF9F5] border border-[#F0E5DD] text-[11px] font-semibold text-[#737373] hover:text-[#202124] shrink-0"
                >
                  Unknown
                </button>
              </div>
              <p className="text-[10px] text-amber-800 mt-1">
                Estimate from a safe spot — never enter floodwater to measure depth.
              </p>
            </div>
          )}

          <div className="grid grid-cols-2 gap-2.5">
            <label className="cursor-pointer flex items-center justify-center gap-2 px-3 py-2.5 rounded-2xl bg-[#FFF9F5] hover:bg-[#FCE9DD]/60 border border-[#F0E5DD] text-xs font-bold text-[#202124] transition">
              <Camera className="w-4 h-4 text-[#F28C45]" />
              <span className="truncate">{photoFile ? photoFile.name : 'Add Photo'}</span>
              <input
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => setPhotoFile(e.target.files?.[0] || null)}
              />
            </label>

            <button
              type="button"
              onClick={toggleVoice}
              className={`flex items-center justify-center gap-2 px-3 py-2.5 rounded-2xl border text-xs font-bold transition ${
                isRecording
                  ? 'bg-red-50 border-red-300 text-red-700'
                  : 'bg-[#FFF9F5] hover:bg-[#FCE9DD]/60 border-[#F0E5DD] text-[#202124]'
              }`}
            >
              {isRecording ? <Square className="w-4 h-4" /> : <Mic className="w-4 h-4 text-[#F28C45]" />}
              <span>{isRecording ? 'Stop Voice' : voiceBlob ? 'Voice Attached' : 'Voice Note'}</span>
            </button>
          </div>

          <div>
            <label className="block text-xs font-bold text-[#202124] mb-1.5">Notes</label>
            <textarea
              rows={3}
              placeholder="Describe blocked road name, nearby bridge or water level..."
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-2xl bg-[#FFF9F5] border border-[#F0E5DD] text-sm text-[#202124] outline-none focus:border-[#F28C45]"
            />
          </div>

          {!officialLogin&&<div className="rounded-xl p-3 bg-orange-50 text-xs space-y-2">
            <b>{destination==='team'?'Field Crew · '+teamName:destination==='practice'?'Field Crew · Practice on this browser':destination==='staff'?'Use your staff workspace':destination==='checking'?'Checking team access…':'Team unavailable. Refresh to retry.'}</b>
            {destination==='practice'&&<p>Shared with anyone using demo roles here, including the pin and attachments. Use sample details only. No emergency dispatch. Join a team for cross-device reports.</p>}
            {destination==='team'&&<p>Your pin and notes are shared with the private team. No emergency dispatch.</p>}
            {(photoFile||voiceBlob)&&<button type="button" className="underline" onClick={()=>{setPhotoFile(null);setVoiceBlob(null)}}>Remove attachments</button>}
            <a className="block underline font-bold" href={destination==='practice'?'#/demo/field_crew':'#/business'}>{destination==='practice'?'Open Field Crew demo →':'Open team workspace →'}</a>
          </div>}
          <button
            type="submit"
            disabled={submitting || isRecording || !canSubmitReport || !['practice','team','official'].includes(destination)}
            title={!canSubmitReport ? 'Enter water depth, severity, and location first' : 'Submit Hazard Report'}
            className="w-full py-3.5 rounded-2xl raksha-btn-primary font-bold text-sm flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Send className="w-4 h-4" />
            <span>{submitting ? 'Submitting Report...' : t(lang, 'submit_report')}</span>
          </button>
        </form>

        {/* Submitted Reports & Offline Queue */}
        <div className={'lg:col-span-6 space-y-4 '+(lookup?'order-first lg:order-last':'')}>
          <div className="raksha-card p-4 space-y-2 text-sm">
            <label className="block font-bold">Report city
              <select className="block w-full border rounded-xl bg-white p-2 mt-1" value={currentCityId} onChange={e=>{onSelectCity(e.target.value);setCoords(null);setGpsMsg('');setLocationSource('unset');}}>
                {CITY_PRESETS.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
            <div className="flex gap-2">
              <input aria-label="Find report ID" className="border p-2 rounded-xl flex-1 min-w-0" placeholder="Find report ID" value={lookup} onChange={e=>setLookup(e.target.value)}/>
              {officialLogin && lookup.trim() && (
                <button
                  type="button"
                  disabled={timelineLoading}
                  onClick={() => handleTrackTimeline(lookup.trim())}
                  className="px-3 py-2 rounded-xl raksha-btn-primary text-xs font-bold shrink-0 disabled:opacity-50"
                >
                  {t(lang, 'timeline_track_btn')}
                </button>
              )}
              {lookup&&<button type="button" className="underline text-xs" onClick={()=>setLookup('')}>Show all</button>}
            </div>
            <p className="text-xs">
              {officialLogin
                ? (viewerUserId ? t(lang, 'timeline_only_own_note') : t(lang, 'timeline_sign_in_prompt'))
                : `Tracked reports across cities and community reports${selectedDistrict ? ` from ${selectedDistrict}` : ''}.`}
            </p>
            {notice&&<p role="status">{notice}</p>}
            {destination==='error'&&<p>Team lookup failed. Refresh to check access.</p>}
          </div>

          {(timelineLoading || timelineError || activeTimeline) && (
            <section className="raksha-card p-4 border border-orange-200 bg-[#FFF9F5] space-y-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-bold text-sm text-[#202124]">
                  {t(lang, 'timeline_heading')}
                  {activeTimeline ? ` · ${activeTimeline.reportId}` : ''}
                </h3>
                <button
                  type="button"
                  onClick={() => {
                    if (timelineAbortRef.current) timelineAbortRef.current.abort();
                    setActiveTimeline(null);
                    setTimelineError(null);
                    setTimelineLoading(false);
                  }}
                  className="text-[11px] font-bold underline text-[#737373]"
                >
                  {t(lang, 'timeline_close')}
                </button>
              </div>
              {timelineLoading && (
                <p role="status" className="text-[#737373]">
                  {timelineWaking ? t(lang, 'server_waking_up') : t(lang, 'timeline_loading')}
                </p>
              )}
              {timelineError && (
                <div role="alert" className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-red-800 font-semibold">
                  {timelineErrorText(timelineError)}
                </div>
              )}
              {activeTimeline && (
                <div className="space-y-2">
                  <div className="flex flex-wrap gap-3 text-[#202124]">
                    <span>
                      {t(lang, 'timeline_current_stage')}: <b>{getStageLabel(activeTimeline.currentStage, lang)}</b>
                    </span>
                    <span>
                      {t(lang, 'timeline_next_role')}: <b>{getRoleLabel(activeTimeline.nextOwnerRole, lang)}</b>
                    </span>
                  </div>
                  <div className="space-y-1">
                    <div className="text-[11px] font-bold text-[#737373]">{t(lang, 'timeline_history_label')}</div>
                    {activeTimeline.history.length === 0 ? (
                      <div className="text-[11px] text-[#737373]">{t(lang, 'timeline_no_history')}</div>
                    ) : (
                      <ol className="space-y-1 border-l-2 border-orange-200 pl-3">
                        {activeTimeline.history.map((h, i) => (
                          <li key={`${h.toStatus}-${i}`} className="text-[11px] text-[#202124]">
                            <b>{getStageLabel(h.toStatus, lang)}</b>
                            {h.actorRole ? ` · ${getRoleLabel(h.actorRole, lang)}` : ''}
                            {h.at ? ` · ${new Date(h.at).toLocaleString(lang === 'hi' ? 'hi-IN' : 'en-IN')}` : ''}
                          </li>
                        ))}
                      </ol>
                    )}
                  </div>
                  <p className="text-[10px] text-[#737373]">{t(lang, 'timeline_privacy_note')}</p>
                </div>
              )}
            </section>
          )}
          <div className="flex items-center justify-between">
            <h2 className="font-display text-base font-extrabold text-[#202124]">
              Recent Community &amp; Field Reports
            </h2>
            <button
              type="button"
              onClick={loadReports}
              className="text-xs font-bold text-[#E87532] flex items-center gap-1 hover:underline"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Refresh</span>
            </button>
          </div>

          {offlineQueue.length > 0 && (
            <div className="space-y-2">
              {offlineQueue.map((q) => {
                const displayTitle =
                  q.title ||
                  `${(q.hazard_type || 'flooded_road').replace(/_/g, ' ')} (${formatWaterDepthDisplay(q.water_depth_cm, lang)})`;
                return (
                  <div key={q.client_report_id} className="raksha-card p-3.5 border-yellow-300 bg-yellow-50/50 space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-bold text-[#202124] capitalize">{displayTitle}</span>
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                            q.sync_status === 'rejected'
                              ? 'bg-red-100 text-red-800'
                              : 'bg-yellow-100 text-yellow-900'
                          }`}
                        >
                          {q.sync_status || 'pending'}
                        </span>
                        <button
                          type="button"
                          onClick={async () => {
                            const r = await api.retryOfflineFieldReport(q.client_report_id);
                            setOfflineQueue(api.getOfflineFieldReports());
                            if (r.synced) {
                              setFeedback({ ok: true, text: 'Queued report synced successfully.' });
                              await Promise.all([loadReports(), onRefreshIncidents()]);
                            } else {
                              setFeedback({ ok: false, text: `Retry failed: ${r.error}` });
                            }
                          }}
                          className="text-[10px] font-bold text-[#E87532] hover:underline"
                        >
                          Retry
                        </button>
                        <button
                          type="button"
                          onClick={() => setOfflineQueue(api.removeOfflineFieldReport(q.client_report_id))}
                          className="text-[10px] font-bold text-red-600 hover:underline"
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                    <p className="text-xs text-[#737373]">{q.description}</p>
                    {q.lat != null && q.lon != null && (
                      <div className="text-[11px] text-[#737373]">
                        Location ({q.location_source || 'gps'}): {Number(q.lat).toFixed(4)}, {Number(q.lon).toFixed(4)}
                      </div>
                    )}
                    {q.sync_error && (
                      <div className="text-[11px] text-red-700 font-semibold">Retry note: {q.sync_error}</div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {combined.length === 0 && (lookup || incidents.length === 0) && !notice ? (
            <div className="raksha-card p-6 text-center text-xs text-[#737373]">
              No match in {selectedDistrict}. Check the report city or clear the ID filter.
            </div>
          ) : (
            <div className="space-y-3">
              {combined.map((r) => {
                const statusMap = {
                  pending: 'Submitted',
                  under_verification: 'Under Verification',
                  community_confirmed: 'Community Confirmed',
                  verified: 'Authority Verified',
                  action_in_progress: 'Action in Progress',
                  resolved: 'Resolved',
                  rejected: 'Rejected',
                  duplicate: 'Duplicate',
                };
                const statusLabel = r.workflow || statusMap[r.verification_status] || 'Submitted';
                return (
                  <div key={r.id || r.client_report_id} className="raksha-card p-4 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-bold text-[#202124] capitalize">
                        {(r.hazard_type || 'hazard').replace(/_/g, ' ')}
                      </span>
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase border ${
                          r.verification_status === 'verified' || r.verification_status === 'resolved'
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : r.verification_status === 'rejected'
                            ? 'bg-red-50 text-red-700 border-red-200'
                            : 'bg-yellow-50 text-yellow-800 border-yellow-200'
                        }`}
                      >
                        {statusLabel}
                      </span>
                    </div>
                    {r.workflow?<div className="text-xs font-bold text-orange-900">
                      <p>{nextRole(r.workflow)==='Closed'?'Review complete':'Next · '+nextRole(r.workflow)}</p>
                      <p>{r.history.map(h=>h.status||h.action).join(' → ')}</p>
                      <a className="underline" href={destination==='team'?'#/business':r.workflow==='Field verified'?'#/demo/dispatcher':'#/demo/field_crew'}>{destination==='team'?'Team workspace':r.workflow==='Field verified'?'Open Dispatcher':'Open Field Crew'}</a>
                    </div>:['practice','team'].includes(destination)&&/^FREP-/i.test(r.id)&&!['resolved','rejected','verified'].includes(r.verification_status)&&
                      <button disabled={submitting} className="rounded-xl bg-orange-700 text-white px-4 py-3 font-bold text-sm" onClick={async()=>{
                        if(!window.confirm('Only transfer your own report. Share this text and pin with '+(destination==='team'?teamName:'this browser’s demo users')+'?'))return;
                        setSubmitting(true);
                        try{await routeReport({...r,region_id:r.region_id||currentCityId});}catch(e){setFeedback({ok:false,text:e.message});}finally{setSubmitting(false);}
                      }}>Send to Field Crew · {destination==='team'?teamName:'Practice'}</button>}
                    <p className="text-xs text-[#737373]">{r.description || r.notes || 'Observation uploaded'}</p>
                    <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#737373] pt-1">
                      <span className="font-mono text-[#202124]">{r.id}</span>
                      <span className="flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        {r.created_at ? new Date(r.created_at).toLocaleString() : 'Recent'}
                      </span>
                      {r.lat != null && r.lon != null && (
                        <span>
                          {Number(r.lat).toFixed(4)}, {Number(r.lon).toFixed(4)}
                        </span>
                      )}
                      <span>
                        {lang === 'hi' ? 'पानी:' : 'Water:'} {formatWaterDepthDisplay(r.water_depth_cm, lang)}
                      </span>
                      {officialLogin && r.id && !/^FREP-/i.test(String(r.id)) && (
                        <button
                          type="button"
                          onClick={() => handleTrackTimeline(r.id)}
                          className="ml-auto px-2.5 py-1 rounded-lg bg-[#FCE9DD] text-[#9A3412] font-bold text-[11px] hover:bg-[#F6B17A]/50"
                        >
                          {t(lang, 'timeline_track_btn')}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}

              {!lookup&&incidents.length>0&&<h3 className="font-bold text-sm">Other area alerts{selectedDistrict ? ` · ${selectedDistrict}` : ''}</h3>}
              {!lookup&&incidents.slice(0, 5).map((inc) => (
                <div key={inc.id} className="raksha-card p-4 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-bold text-[#202124]">{inc.title}</span>
                    <span className="px-2.5 py-0.5 rounded-full bg-[#FCE9DD] text-[#E87532] text-[10px] font-bold">
                      {inc.severity}
                    </span>
                  </div>
                  <p className="text-xs text-[#737373]">{inc.description}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

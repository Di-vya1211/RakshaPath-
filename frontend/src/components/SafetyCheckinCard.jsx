import React, { useState } from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  PhoneCall,
  RefreshCw,
  Trash2,
  ShieldAlert,
  Clock,
} from 'lucide-react';
import { getDevicePosition } from '../api/geolocation';
import {
  createCheckinRecord,
  enqueueCheckin,
  formatCheckinTimeIst,
  loadCheckinQueue,
  normalizeSafetyStatus,
  removeQueuedCheckin,
  submitSafetyCheckin,
} from '../api/safetyCheckin.mjs';
import { t } from '../api/i18n';

export default function SafetyCheckinCard({ lang = 'en' }) {
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [serverWaking, setServerWaking] = useState(false);
  const [retryingId, setRetryingId] = useState(null);
  const [lastResult, setLastResult] = useState(null); // { kind: 'received' | 'queued' | 'need_help_hint', safetyStatus, checkinId?, recordedAt }
  const [queue, setQueue] = useState(() => loadCheckinQueue());

  const handleCheckin = async (safetyStatus) => {
    if (submitting) return;
    setSubmitting(true);
    setLastResult(null);
    const recordedAt = new Date().toISOString();

    let lat = null;
    let lon = null;
    try {
      const { pos } = await getDevicePosition();
      if (pos?.coords) {
        lat = pos.coords.latitude;
        lon = pos.coords.longitude;
      }
    } catch {
      // Optional GPS — never block a safety check-in if GPS is denied or unavailable.
    }

    const record = createCheckinRecord({
      safetyStatus,
      lat,
      lon,
      note,
      recordedAt,
    });

    const res = await submitSafetyCheckin(record, {
      onSlowRequest: (slow) => setServerWaking(slow),
    });
    setServerWaking(false);
    if (res.ok) {
      setLastResult({
        kind: 'received',
        safetyStatus: res.safetyStatus,
        checkinId: res.checkinId,
        recordedAt: res.recordedAt,
        duplicate: Boolean(res.duplicate),
        isDemo: Boolean(res.isDemo),
        autoDispatch: Boolean(res.autoDispatch),
        realDispatch: Boolean(res.realDispatch),
      });
      setNote('');
    } else {
      const next = enqueueCheckin(record);
      setQueue(next);
      setLastResult({
        kind: 'queued',
        safetyStatus: record.safety_status,
        recordedAt: record.recorded_at,
      });
    }
    setSubmitting(false);
  };

  const handleRetryQueued = async (item) => {
    if (!item || retryingId) return;
    setRetryingId(item.client_event_id);
    try {
      // Always sends the original recorded_at timestamp captured when the user tapped the button.
      const res = await submitSafetyCheckin(item);
      if (res.ok) {
        const next = removeQueuedCheckin(item.client_event_id);
        setQueue(next);
        setLastResult({
          kind: 'received',
          safetyStatus: res.safetyStatus,
          checkinId: res.checkinId,
          recordedAt: item.recorded_at,
          duplicate: Boolean(res.duplicate),
          isDemo: Boolean(res.isDemo),
          autoDispatch: Boolean(res.autoDispatch),
          realDispatch: Boolean(res.realDispatch),
        });
      } else {
        setLastResult({
          kind: 'queued',
          safetyStatus: normalizeSafetyStatus(item.safety_status) || item.safety_status,
          recordedAt: item.recorded_at,
        });
      }
    } finally {
      setRetryingId(null);
    }
  };

  const handleClearQueued = (clientEventId) => {
    const next = removeQueuedCheckin(clientEventId);
    setQueue(next);
  };

  const needHelpHighlighted =
    normalizeSafetyStatus(lastResult?.safetyStatus) === 'NEED_HELP' ||
    queue.some((item) => normalizeSafetyStatus(item.safety_status) === 'NEED_HELP');

  return (
    <section className="raksha-card p-5 space-y-3.5 border border-[#F0E5DD]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldAlert className="w-5 h-5 text-[#E87532]" />
          <h2 className="text-base font-extrabold text-[#202124]">{t(lang, 'checkin_title')}</h2>
        </div>
        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-300">
          {t(lang, 'checkin_manual_badge')}
        </span>
      </div>

      {/* For Need Help, Call 112 is ALWAYS shown first above everything else */}
      {needHelpHighlighted && (
        <div className="space-y-2">
          <a
            href="tel:112"
            className="w-full py-3 px-4 rounded-2xl bg-red-600 hover:bg-red-700 text-white font-extrabold text-sm flex items-center justify-center gap-2 shadow-sm"
          >
            <PhoneCall className="w-4 h-4" />
            <span>{t(lang, 'checkin_call_112')}</span>
          </a>
        </div>
      )}

      <p className="text-xs text-[#737373] leading-relaxed">{t(lang, 'checkin_subtitle')}</p>

      <input
        type="text"
        maxLength={240}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder={t(lang, 'checkin_note_placeholder')}
        className="w-full px-3 py-2 rounded-xl bg-[#FFF9F5] border border-[#F0E5DD] text-xs text-[#202124] outline-none focus:border-[#F28C45]"
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <button
          type="button"
          disabled={submitting}
          onClick={() => handleCheckin('SAFE')}
          className="py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-extrabold text-xs flex items-center justify-center gap-1.5 transition"
        >
          <CheckCircle2 className="w-4 h-4" />
          <span>{t(lang, 'checkin_safe_btn')}</span>
        </button>

        <button
          type="button"
          disabled={submitting}
          onClick={() => handleCheckin('NEED_HELP')}
          className="py-2.5 px-4 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white font-extrabold text-xs flex items-center justify-center gap-1.5 transition"
        >
          <AlertTriangle className="w-4 h-4" />
          <span>{t(lang, 'checkin_help_btn')}</span>
        </button>
      </div>

      {/* Always keep Call 112 handy even before tapping Need Help */}
      {!needHelpHighlighted && (
        <a
          href="tel:112"
          className="inline-flex items-center gap-1.5 text-xs font-bold text-red-700 hover:underline"
        >
          <PhoneCall className="w-3.5 h-3.5" />
          <span>{t(lang, 'checkin_call_112')}</span>
        </a>
      )}

      {serverWaking && (
        <div role="status" className="p-2.5 rounded-xl bg-amber-50 border border-amber-300 text-xs text-amber-950 font-semibold flex items-center gap-2">
          <RefreshCw className="w-3.5 h-3.5 shrink-0 animate-spin text-amber-700" />
          <span>{t(lang, 'server_waking_up')}</span>
        </div>
      )}

      {lastResult?.kind === 'received' && (
        <div role="status" className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-xs text-amber-950 space-y-1">
          <div className="font-bold">{t(lang, 'checkin_received_msg')}</div>
          {lastResult.isDemo && (
            <div className="text-[11px] font-bold text-red-800">{t(lang, 'checkin_demo_notice')}</div>
          )}
          {lastResult.duplicate && (
            <div className="text-[11px] font-semibold text-amber-900">{t(lang, 'checkin_duplicate_msg')}</div>
          )}
          <div className="text-[11px] font-mono text-[#202124]">
            {t(lang, 'checkin_ref_label')}: {lastResult.checkinId} · {formatCheckinTimeIst(lastResult.recordedAt, lang)}
          </div>
        </div>
      )}

      {lastResult?.kind === 'queued' && (
        <div role="alert" className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-xs text-amber-950 font-semibold">
          {t(lang, 'checkin_queued_msg')}
        </div>
      )}

      {/* Manual-only offline queue (never auto-sends) */}
      {queue.length > 0 && (
        <div className="pt-2 border-t border-[#F0E5DD] space-y-2">
          <div className="text-xs font-bold text-[#202124]">
            {t(lang, 'checkin_queue_title')} ({queue.length})
          </div>
          {queue.map((item) => {
            const isNeedHelp = normalizeSafetyStatus(item.safety_status) === 'NEED_HELP';
            return (
            <div
              key={item.client_event_id}
              className={`p-3 rounded-xl border text-xs space-y-1.5 ${
                isNeedHelp
                  ? 'bg-red-50/70 border-red-200'
                  : 'bg-[#FFF9F5] border-[#F0E5DD]'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-[#202124]">
                  {isNeedHelp
                    ? t(lang, 'checkin_help_btn')
                    : t(lang, 'checkin_safe_btn')}
                </span>
                <span className="px-2 py-0.5 rounded bg-amber-100 border border-amber-300 text-amber-950 text-[10px] font-extrabold">
                  {t(lang, 'checkin_not_sent_yet')}
                </span>
              </div>
              <div className="flex items-center gap-1.5 text-[11px] text-[#737373]">
                <Clock className="w-3 h-3" />
                <span>
                  {t(lang, 'checkin_original_time')}: <b>{formatCheckinTimeIst(item.recorded_at, lang)}</b>
                </span>
              </div>
              {item.note && <div className="text-[11px] text-[#202124]">{item.note}</div>}
              <div className="flex flex-wrap gap-2 pt-0.5">
                {isNeedHelp && (
                  <a
                    href="tel:112"
                    className="px-2.5 py-1 rounded-lg bg-red-600 text-white font-bold text-[11px] inline-flex items-center gap-1"
                  >
                    <PhoneCall className="w-3 h-3" />
                    <span>{t(lang, 'checkin_call_112')}</span>
                  </a>
                )}
                <button
                  type="button"
                  disabled={retryingId === item.client_event_id}
                  onClick={() => handleRetryQueued(item)}
                  className="px-2.5 py-1 rounded-lg bg-white border border-[#F0E5DD] text-[#202124] font-bold text-[11px] inline-flex items-center gap-1 disabled:opacity-50"
                >
                  <RefreshCw className={`w-3 h-3 ${retryingId === item.client_event_id ? 'animate-spin' : ''}`} />
                  <span>{t(lang, 'checkin_retry_btn')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleClearQueued(item.client_event_id)}
                  className="px-2.5 py-1 rounded-lg bg-white border border-red-200 text-red-700 font-bold text-[11px] inline-flex items-center gap-1"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>{t(lang, 'checkin_clear_btn')}</span>
                </button>
              </div>
            </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

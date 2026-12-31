import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  HelpCircle,
  RefreshCw,
  PhoneCall,
  Clock,
  Info,
  Mountain,
} from 'lucide-react';
import {
  DEFAULT_SEGMENT_EXPIRY_MS,
  DEMO_STATUS_PRESETS,
  GUPTKASHI_CORRIDOR_ID,
  buildDemoCorridorSegments,
  fetchCorridorStatus,
  formatRoadUpdatedAt,
  getDefaultUnknownSegments,
  resolveSegmentStatus,
  summarizeCorridorStatus,
} from '../api/roadStatus.mjs';
import { t } from '../api/i18n';
import Nh107CorridorPanel from './Nh107CorridorPanel';
import SafetyCheckinCard from './SafetyCheckinCard';
import { API_BASE_URL } from '../api/config.mjs';
import { loadRoadStatusCache, saveRoadStatusCache } from '../api/offlineCache.mjs';

const API_BASE = API_BASE_URL;

const STATUS_META = {
  open: {
    Icon: CheckCircle2,
    badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-300',
    cardClass: 'border-emerald-200 bg-white',
    symbol: '●',
    labelKey: 'road_status_open',
  },
  caution: {
    Icon: AlertTriangle,
    badgeClass: 'bg-amber-50 text-amber-900 border-amber-300',
    cardClass: 'border-amber-300 bg-amber-50/40',
    symbol: '▲',
    labelKey: 'road_status_caution',
  },
  closed: {
    Icon: XCircle,
    badgeClass: 'bg-red-50 text-red-800 border-red-300',
    cardClass: 'border-red-300 bg-red-50/40',
    symbol: '✖',
    labelKey: 'road_status_closed',
  },
  unknown: {
    Icon: HelpCircle,
    badgeClass: 'bg-slate-100 text-slate-800 border-slate-300',
    cardClass: 'border-slate-300 bg-slate-50/60',
    symbol: '?',
    labelKey: 'road_status_unknown',
  },
};

function getReasonNote(seg, lang) {
  if (seg.reason === 'expired_to_unknown') return t(lang, 'road_status_expired_note');
  if (seg.reason === 'future_timestamp') return t(lang, 'road_status_future_note');
  if (seg.reason === 'missing_or_invalid_timestamp' || seg.reason === 'invalid_expiry_timestamp') {
    return t(lang, 'road_status_invalid_ts_note');
  }
  return null;
}

export default function RoadStatusView({
  lang = 'en',
  operatingMode = 'hybrid',
  onBackHome = () => {},
}) {
  const [liveSegments, setLiveSegments] = useState(() => getDefaultUnknownSegments());
  const [feedSource, setFeedSource] = useState('unavailable'); // 'live' | 'cached' | 'unavailable'
  const [cachedSavedAt, setCachedSavedAt] = useState(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [showDemo, setShowDemo] = useState(false);
  const [demoPreset, setDemoPreset] = useState('expired_and_caution');
  const [nowMs, setNowMs] = useState(() => Date.now());

  const loadStatus = useCallback(async (signal) => {
    setIsRefreshing(true);
    try {
      const result = await fetchCorridorStatus(GUPTKASHI_CORRIDOR_ID, {
        signal,
        apiBase: API_BASE,
      });
      if (signal?.aborted) return;
      if (result.source === 'live') {
        saveRoadStatusCache(result.segments);
        setLiveSegments(result.segments);
        setFeedSource('live');
        setCachedSavedAt(null);
      } else {
        const cached = loadRoadStatusCache();
        if (cached) {
          setLiveSegments(cached.segments);
          setFeedSource('cached');
          setCachedSavedAt(cached.savedAt);
        } else {
          setLiveSegments(result.segments);
          setFeedSource('unavailable');
          setCachedSavedAt(null);
        }
      }
      setNowMs(Date.now());
    } catch (err) {
      if (signal?.aborted || err?.name === 'AbortError') return;
      const cached = loadRoadStatusCache();
      if (cached) {
        setLiveSegments(cached.segments);
        setFeedSource('cached');
        setCachedSavedAt(cached.savedAt);
      } else {
        setLiveSegments(getDefaultUnknownSegments());
        setFeedSource('unavailable');
        setCachedSavedAt(null);
      }
      setNowMs(Date.now());
    } finally {
      if (!signal?.aborted) setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    fetchCorridorStatus(GUPTKASHI_CORRIDOR_ID, {
      signal: controller.signal,
      apiBase: API_BASE,
    })
      .then((result) => {
        if (!active || controller.signal.aborted) return;
        if (result.source === 'live') {
          saveRoadStatusCache(result.segments);
          setLiveSegments(result.segments);
          setFeedSource('live');
          setCachedSavedAt(null);
        } else {
          const cached = loadRoadStatusCache();
          if (cached) {
            setLiveSegments(cached.segments);
            setFeedSource('cached');
            setCachedSavedAt(cached.savedAt);
          } else {
            setLiveSegments(result.segments);
            setFeedSource('unavailable');
            setCachedSavedAt(null);
          }
        }
        setNowMs(Date.now());
      })
      .catch((err) => {
        if (!active || controller.signal.aborted || err?.name === 'AbortError') return;
        const cached = loadRoadStatusCache();
        if (cached) {
          setLiveSegments(cached.segments);
          setFeedSource('cached');
          setCachedSavedAt(cached.savedAt);
        } else {
          setLiveSegments(getDefaultUnknownSegments());
          setFeedSource('unavailable');
          setCachedSavedAt(null);
        }
        setNowMs(Date.now());
      });
    const tick = setInterval(() => setNowMs(Date.now()), 60000);
    return () => {
      active = false;
      controller.abort();
      clearInterval(tick);
    };
  }, []);

  const demoAllowed = operatingMode !== 'live';
  const activeDemoSegments = useMemo(
    () =>
      demoAllowed && showDemo
        ? buildDemoCorridorSegments({
            preset: demoPreset,
            operatingMode,
            enabled: true,
            nowMs,
          })
        : null,
    [demoAllowed, showDemo, demoPreset, operatingMode, nowMs]
  );

  const isDemoActive = Boolean(activeDemoSegments);
  const rawSegments = activeDemoSegments || liveSegments;
  const resolvedSegments = useMemo(
    () => rawSegments.map((seg) => resolveSegmentStatus(seg, { nowMs })),
    [rawSegments, nowMs]
  );
  const overallStatus = useMemo(
    () => summarizeCorridorStatus(resolvedSegments),
    [resolvedSegments]
  );
  const overallMeta = STATUS_META[overallStatus] || STATUS_META.unknown;
  const OverallIcon = overallMeta.Icon;
  const expiryHours = Math.round(DEFAULT_SEGMENT_EXPIRY_MS / (60 * 60 * 1000));

  const overallMessage =
    overallStatus === 'closed'
      ? t(lang, 'road_status_closed_warning')
      : overallStatus === 'caution'
      ? t(lang, 'road_status_caution_warning')
      : overallStatus === 'open'
      ? t(lang, 'road_status_open_note')
      : t(lang, 'road_status_unknown_warning');

  return (
    <div className="flex-1 overflow-y-auto bg-[#FFF9F5] pb-24 md:pb-12 text-[#202124]">
      <div className="raksha-peach-banner border-b border-[#F0E5DD] px-4 sm:px-6 pt-5 pb-7">
        <div className="max-w-3xl mx-auto space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={onBackHome}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white border border-[#F0E5DD] text-xs font-bold text-[#202124] hover:border-[#F6B17A] transition"
            >
              <ArrowLeft className="w-3.5 h-3.5 text-[#E87532]" />
              <span>{t(lang, 'road_status_back_home')}</span>
            </button>

            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white border border-[#F0E5DD] text-xs font-bold text-[#E87532]">
              <Mountain className="w-3.5 h-3.5" />
              <span>{t(lang, 'road_status_corridor')}</span>
            </span>
          </div>

          <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-[#202124] leading-snug">
            {t(lang, 'road_status_title')}
          </h1>
          <p className="text-sm text-[#737373] leading-relaxed">
            {t(lang, 'road_status_subtitle')}
          </p>
        </div>
      </div>

      <div className="max-w-3xl mx-auto px-4 sm:px-6 -mt-3 space-y-4">
        {/* Prominent DEMO Banner */}
        {isDemoActive && (
          <div
            role="alert"
            className="p-3.5 rounded-2xl bg-amber-100 border-2 border-amber-500 text-amber-950 text-xs font-bold flex items-start gap-2.5 shadow-sm"
          >
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <span>{t(lang, 'road_status_demo_banner')}</span>
          </div>
        )}

        {/* Overall Corridor Summary Card */}
        <div className={`raksha-card p-5 border-2 ${overallMeta.cardClass} space-y-3`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 flex-wrap">
              <span
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-xs font-extrabold ${overallMeta.badgeClass}`}
              >
                <OverallIcon className="w-4 h-4" />
                <span>
                  {overallMeta.symbol} {t(lang, overallMeta.labelKey)}
                </span>
              </span>
              {isDemoActive && (
                <span className="px-2 py-0.5 rounded-full bg-amber-300 text-amber-950 border border-amber-500 text-[10px] font-extrabold uppercase">
                  DEMO
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => loadStatus()}
                disabled={isRefreshing}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#F0E5DD] text-xs font-bold text-[#202124] hover:border-[#F6B17A] disabled:opacity-50 transition"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
                <span>{t(lang, 'road_status_refresh')}</span>
              </button>
              <a
                href="tel:112"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-extrabold transition"
              >
                <PhoneCall className="w-3.5 h-3.5" />
                <span>{t(lang, 'road_status_call_112')}</span>
              </a>
            </div>
          </div>

          <p className="text-sm font-bold text-[#202124]">{overallMessage}</p>

          {!isDemoActive && feedSource === 'cached' && cachedSavedAt && (
            <div role="status" className="p-2.5 rounded-xl bg-amber-50 border border-amber-300 text-xs text-amber-950 font-semibold flex items-start gap-2">
              <Info className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <span>
                {t(lang, 'offline_cached_road_banner')} {formatRoadUpdatedAt(cachedSavedAt, { lang, nowMs })}. {t(lang, 'offline_cached_expiry_note')}
              </span>
            </div>
          )}

          {!isDemoActive && feedSource === 'unavailable' && (
            <div className="p-2.5 rounded-xl bg-white/80 border border-[#F0E5DD] text-xs text-[#737373] flex items-start gap-2">
              <Info className="w-4 h-4 text-[#E87532] shrink-0 mt-0.5" />
              <span>{t(lang, 'road_status_backend_unavailable')}</span>
            </div>
          )}

          <div className="flex items-center gap-1.5 text-[11px] text-[#737373]">
            <Clock className="w-3.5 h-3.5 shrink-0" />
            <span>
              {t(lang, 'road_status_expiry_rule')} ({lang === 'hi' ? `${expiryHours} घंटे` : `${expiryHours}h`})
            </span>
          </div>
        </div>

        {/* Segment Cards */}
        <div className="space-y-3">
          {resolvedSegments.map((seg) => {
            const meta = STATUS_META[seg.effectiveStatus] || STATUS_META.unknown;
            const StatusIcon = meta.Icon;
            const reasonNote = getReasonNote(seg, lang);
            const fromLabel = lang === 'hi' ? seg.from_hi : seg.from_name;
            const toLabel = lang === 'hi' ? seg.to_hi : seg.to_name;
            const note = lang === 'hi' ? seg.note_hi || seg.note_en : seg.note_en || seg.note_hi;
            const sourceText = seg.is_demo
              ? t(lang, 'road_status_demo_source')
              : seg.source_name || t(lang, 'road_status_no_source');
            const updatedText = seg.updated_at
              ? formatRoadUpdatedAt(seg.updated_at, { lang, nowMs })
              : null;

            return (
              <section
                key={seg.segment_id}
                className={`raksha-card p-5 border ${meta.cardClass} space-y-2.5`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="text-base font-extrabold text-[#202124]">
                      {fromLabel} – {toLabel}
                    </h2>
                    <div className="text-[11px] text-[#737373] font-mono">{seg.segment_id}</div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {seg.is_demo && (
                      <span className="px-2 py-0.5 rounded-full bg-amber-300 text-amber-950 border border-amber-500 text-[10px] font-extrabold uppercase">
                        DEMO
                      </span>
                    )}
                    <span
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full border text-xs font-extrabold ${meta.badgeClass}`}
                    >
                      <StatusIcon className="w-3.5 h-3.5" />
                      <span>
                        {meta.symbol} {t(lang, meta.labelKey)}
                      </span>
                    </span>
                  </div>
                </div>

                {seg.effectiveStatus === 'unknown' && (
                  <div className="p-2.5 rounded-xl bg-slate-100 border border-slate-300 text-xs font-bold text-slate-900">
                    {t(lang, 'road_status_unknown_warning')}
                  </div>
                )}

                {reasonNote && (
                  <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs font-semibold text-amber-950">
                    {reasonNote}
                  </div>
                )}

                {note && <p className="text-xs text-[#202124] leading-relaxed">{note}</p>}

                <div className="pt-2 border-t border-[#F0E5DD] grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  <div>
                    <span className="text-[#737373] font-semibold">{t(lang, 'road_status_source')}: </span>
                    <span className="font-bold text-[#202124]">{sourceText}</span>
                  </div>
                  <div className="sm:text-right">
                    <span className="text-[#737373] font-semibold">{t(lang, 'road_status_last_updated')}: </span>
                    <span className="font-bold text-[#202124]">
                      {updatedText || t(lang, 'road_status_not_updated')}
                    </span>
                  </div>
                </div>
              </section>
            );
          })}
        </div>

        {/* Traveller Safe / Need Help Check-in (road status screen only) */}
        <SafetyCheckinCard lang={lang} />

        {/* NH107 Read-Only Map Preview (strictly isolated from DEMO controls below) */}
        <Nh107CorridorPanel lang={lang} />

        {/* Opt-in DEMO Controls (OFF by default, never enabled in LIVE mode) */}
        {demoAllowed && (
          <div className="raksha-card p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs text-[#737373]">
                {lang === 'hi'
                  ? 'परीक्षण के लिए (लाइव डेटा नहीं)'
                  : 'For testing only (not live data)'}
              </div>
              <button
                type="button"
                onClick={() => setShowDemo((v) => !v)}
                className={`px-3 py-1.5 rounded-xl border text-xs font-bold transition ${
                  showDemo
                    ? 'bg-amber-200 border-amber-500 text-amber-950'
                    : 'bg-white border-[#F0E5DD] text-[#202124] hover:border-[#F6B17A]'
                }`}
              >
                {showDemo ? t(lang, 'road_status_demo_hide') : t(lang, 'road_status_demo_toggle')}
              </button>
            </div>

            {showDemo && (
              <div className="flex flex-wrap gap-2 pt-1 border-t border-[#F0E5DD]">
                {DEMO_STATUS_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setDemoPreset(p.id)}
                    className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-bold transition ${
                      demoPreset === p.id
                        ? 'bg-amber-500 border-amber-600 text-white'
                        : 'bg-[#FFF9F5] border-[#F0E5DD] text-[#202124] hover:border-amber-400'
                    }`}
                  >
                    {lang === 'hi' ? p.labelHi : p.labelEn}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

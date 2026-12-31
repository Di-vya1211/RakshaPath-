import React, { useEffect, useState, useRef, useCallback } from 'react';
import { MapPin, RefreshCw, ShieldAlert, ArrowLeft, Clock, AlertTriangle, PhoneCall } from 'lucide-react';
import { api } from '../api/client';
import { t } from '../api/i18n';
import { isShareExpiredAt, formatRemainingTime } from '../api/sosShareStatus.mjs';
import MapView from './MapView';

const STALE_THRESHOLD_MS = 120000; // 2 minutes

export default function FamilyShareViewer({ token, onBackHome, lang = 'en' }) {
  const [loading, setLoading] = useState(true);
  const [shareState, setShareState] = useState(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const intervalRef = useRef(null);

  const stopPolling = useCallback(() => {
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
  }, []);

  const fetchShare = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getFamilyShare(token);
      const clientExpired = res?.share?.expires_at
        ? isShareExpiredAt(res.share.expires_at, Date.now()) === true
        : false;
      const terminal =
        clientExpired ||
        res.link_status === 'expired' ||
        res.link_status === 'revoked' ||
        res.link_status === 'unavailable' ||
        res.status === 404 ||
        res.status === 410;

      if (terminal) {
        // Clear any previously cached coordinates & stop polling permanently
        setShareState({
          success: false,
          coordinates_available: false,
          link_status: clientExpired
            ? 'expired'
            : res.link_status || (res.status === 404 ? 'unavailable' : 'expired'),
          detail: clientExpired
            ? t(lang, 'share_viewer_expired')
            : res.detail || t(lang, 'share_viewer_expired'),
        });
        stopPolling();
      } else {
        setShareState(res);
      }
      setNowMs(Date.now());
    } catch {
      setShareState({
        success: false,
        coordinates_available: false,
        link_status: 'network_error',
        detail: t(lang, 'share_viewer_network_err'),
      });
      setNowMs(Date.now());
    } finally {
      setLoading(false);
    }
  }, [token, lang, stopPolling]);

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      try {
        const res = await api.getFamilyShare(token);
        if (cancelled) return;
        const clientExpired = res?.share?.expires_at
          ? isShareExpiredAt(res.share.expires_at, Date.now()) === true
          : false;
        const terminal =
          clientExpired ||
          res.link_status === 'expired' ||
          res.link_status === 'revoked' ||
          res.link_status === 'unavailable' ||
          res.status === 404 ||
          res.status === 410;

        if (terminal) {
          setShareState({
            success: false,
            coordinates_available: false,
            link_status: clientExpired
              ? 'expired'
              : res.link_status || (res.status === 404 ? 'unavailable' : 'expired'),
            detail: clientExpired
              ? t(lang, 'share_viewer_expired')
              : res.detail || t(lang, 'share_viewer_expired'),
          });
          stopPolling();
        } else {
          setShareState(res);
        }
        setNowMs(Date.now());
      } catch {
        if (cancelled) return;
        setShareState({
          success: false,
          coordinates_available: false,
          link_status: 'network_error',
          detail: t(lang, 'share_viewer_network_err'),
        });
        setNowMs(Date.now());
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    run();
    intervalRef.current = setInterval(run, 15000);
    return () => {
      cancelled = true;
      stopPolling();
    };
  }, [token, lang, stopPolling]);

  const share = shareState?.share;
  const expiredNow = share?.expires_at ? isShareExpiredAt(share.expires_at, nowMs) === true : false;
  const available = Boolean(
    !expiredNow && shareState?.success && shareState?.coordinates_available && share
  );
  const updatedMs = share?.updated_at ? new Date(share.updated_at).getTime() : 0;
  const isStale = available && updatedMs > 0 && nowMs - updatedMs > STALE_THRESHOLD_MS;

  const statusHeading = expiredNow
    ? t(lang, 'share_viewer_expired')
    : shareState?.link_status === 'revoked'
    ? t(lang, 'share_viewer_revoked')
    : shareState?.link_status === 'expired'
    ? t(lang, 'share_viewer_expired')
    : shareState?.link_status === 'network_error'
    ? t(lang, 'share_viewer_network_heading')
    : t(lang, 'share_viewer_unavailable');

  return (
    <div className="min-h-screen bg-[#FFF9F5] text-[#202124] flex items-center justify-center p-4">
      <div className="raksha-card max-w-lg w-full p-5 sm:p-6 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h1 className="font-display text-lg font-extrabold">{t(lang, 'share_viewer_title')}</h1>
            <p className="text-[11px] text-[#737373]">{t(lang, 'share_viewer_subtitle')}</p>
          </div>
          <button
            type="button"
            onClick={fetchShare}
            className="p-2 rounded-xl bg-[#FFF9F5] border border-[#F0E5DD] text-[#E87532]"
            title={t(lang, 'share_viewer_refresh')}
            aria-label={t(lang, 'share_viewer_refresh')}
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-900 flex items-start gap-2">
          <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
          <div className="space-y-1">
            <div>{t(lang, 'share_viewer_privacy')}</div>
            <div className="font-semibold">{t(lang, 'share_viewer_demo_note')}</div>
          </div>
        </div>

        {loading && !shareState ? (
          <p className="text-xs text-[#737373]">{t(lang, 'share_viewer_checking')}</p>
        ) : available ? (
          <div className="space-y-3">
            {/* Interactive Tracking Map (with automatic 2D fallback) */}
            <div className="h-56 w-full rounded-2xl overflow-hidden border border-[#F0E5DD]">
              <MapView
                regionCenter={[Number(share.lon), Number(share.lat)]}
                userGpsCoords={[Number(share.lon), Number(share.lat)]}
                fitToRegionOnly
              />
            </div>

            {isStale && (
              <div role="alert" className="p-2.5 rounded-xl bg-amber-50 border border-amber-300 text-[11px] text-amber-900 flex items-center gap-2 font-semibold">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                <span>{t(lang, 'share_viewer_stale')}</span>
              </div>
            )}

            <div className="p-4 rounded-2xl bg-[#FFF9F5] border border-[#F0E5DD] space-y-1.5 text-xs">
              <div className={`flex items-center gap-2 font-bold ${isStale ? 'text-amber-700' : 'text-emerald-700'}`}>
                <MapPin className="w-4 h-4" />
                <span>{isStale ? t(lang, 'share_viewer_last_known') : t(lang, 'share_viewer_active')}</span>
              </div>
              <div className="font-mono text-sm font-bold text-[#202124]">
                {Number(share.lat).toFixed(5)}, {Number(share.lon).toFixed(5)}
              </div>
              {share.accuracy_m != null && (
                <div className="text-[#737373]">±{Math.round(share.accuracy_m)} m</div>
              )}
              <div className="flex items-center gap-1.5 text-[#737373]">
                <Clock className="w-3.5 h-3.5" />
                <span>{new Date(share.updated_at).toLocaleString()}</span>
              </div>
              {share.expires_at && (
                <div className="text-[#737373]">
                  {t(lang, 'share_expires_at')}: {new Date(share.expires_at).toLocaleString()} ({formatRemainingTime(share.expires_at, nowMs, lang)})
                </div>
              )}
              {share.destination_name && (
                <div className="text-[#202124]">
                  <b>{share.destination_name}</b> {share.eta_text ? `(${share.eta_text})` : ''}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div role="alert" className="p-4 rounded-2xl bg-red-50 border border-red-200 text-xs text-red-900 space-y-2">
            <div className="font-bold">{statusHeading}</div>
            <div>{expiredNow ? t(lang, 'share_viewer_expired') : shareState?.detail || t(lang, 'share_viewer_unavailable')}</div>
          </div>
        )}

        <a
          href="tel:112"
          className="w-full py-2.5 px-4 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-extrabold flex items-center justify-center gap-1.5"
        >
          <PhoneCall className="w-3.5 h-3.5" />
          <span>{t(lang, 'share_call_112')}</span>
        </a>

        <button
          type="button"
          onClick={() => onBackHome(available ? [Number(share.lon), Number(share.lat)] : null)}
          className="w-full py-2.5 rounded-xl raksha-btn-primary text-xs font-bold flex items-center justify-center gap-1.5"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>{available ? t(lang, 'share_viewer_open_shared') : t(lang, 'share_viewer_open_map')}</span>
        </button>
      </div>
    </div>
  );
}

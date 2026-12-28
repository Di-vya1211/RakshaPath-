import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CloudRain,
  Eye,
  Info,
  Mountain,
  RefreshCw,
} from 'lucide-react';
import MapView from './MapView';
import {
  NH107_CENTER_LON_LAT,
  fetchNh107SegmentById,
  fetchNh107Segments,
  normalizeCorridorCollection,
  resolveNh107Context,
  normalizeWeatherSnapshot,
} from '../api/nh107Corridor.mjs';
import { t } from '../api/i18n';
import { formatRoadUpdatedAt } from '../api/roadStatus.mjs';
import { loadNh107CorridorCache, saveNh107CorridorCache } from '../api/offlineCache.mjs';

function toRawCorridorDoc(doc, ctx) {
  return {
    type: 'FeatureCollection',
    corridor: doc.corridor,
    preview_only: doc.previewOnly,
    dispatch_allowed: false,
    osm_base_time: doc.osmBaseTime,
    attribution: doc.attribution,
    note: doc.note,
    context: {
      status: ctx.status,
      forecast_window: ctx.forecastWindow,
      start_ist: ctx.startIst,
      end_ist: ctx.endIst,
      requested_utc: ctx.requestedUtc,
      source: ctx.source,
    },
    features: doc.features.map((f) => ({
      type: 'Feature',
      id: f.id,
      geometry: f.geometry,
      properties: {
        ...f.properties,
        status: f.properties.raw_status,
        weather:
          f.properties.weather?.status === 'available'
            ? {
                status: 'available',
                precipitation_mm: f.properties.weather.precipitationMm,
                snowfall_cm: f.properties.weather.snowfallCm,
                peak_sampled_wind_kmh: f.properties.weather.peakWindKmh,
                peak_gust_kmh: f.properties.weather.peakGustKmh,
                grid_km: f.properties.weather.gridKm,
                grid_lat: f.properties.weather.gridLat,
                grid_lon: f.properties.weather.gridLon,
              }
            : f.properties.weather,
        terrain:
          f.properties.terrain?.status === 'available'
            ? {
                status: 'available',
                elevation_m: f.properties.terrain.elevationM,
                slope_deg: f.properties.terrain.slopeDeg,
                local_relief_m: f.properties.terrain.localReliefM,
              }
            : f.properties.terrain,
      },
    })),
  };
}

const BADGE_CLASSES = {
  OPEN: 'bg-emerald-50 text-emerald-800 border-emerald-300',
  CAUTION: 'bg-amber-50 text-amber-900 border-amber-300',
  CLOSED: 'bg-red-50 text-red-800 border-red-300',
  UNKNOWN: 'bg-slate-200 text-slate-800 border-slate-400',
};

function statusLabel(status, lang) {
  if (status === 'OPEN') return t(lang, 'nh107_status_open');
  if (status === 'CAUTION') return t(lang, 'nh107_status_caution');
  if (status === 'CLOSED') return t(lang, 'nh107_status_closed');
  return t(lang, 'nh107_status_unknown');
}

function formatIstWindow(startIso, endIso, lang) {
  if (!startIso || !endIso) return null;
  const fmt = (iso) => {
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return iso;
    return new Date(ms).toLocaleString(lang === 'hi' ? 'hi-IN' : 'en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  };
  return `${fmt(startIso)} – ${fmt(endIso)} IST`;
}

function errorKeyFor(code) {
  if (code === 'geometry_unavailable') return 'nh107_err_503';
  if (code === 'not_found') return 'nh107_err_404';
  if (code === 'invalid_payload') return 'nh107_err_invalid';
  return 'nh107_err_network';
}

export default function Nh107CorridorPanel({ lang = 'en' }) {
  const [rawDoc, setRawDoc] = useState(null);
  const [cachedSavedAt, setCachedSavedAt] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [legFilter, setLegFilter] = useState('ALL');
  const [selectedId, setSelectedId] = useState(null);
  const [selectedDetail, setSelectedDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const detailAbortRef = useRef(null);

  const loadCorridor = useCallback(async (signal) => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetchNh107Segments({ signal, nowMs: Date.now() });
      if (signal?.aborted) return;
      if (!res.ok) {
        const cached = loadNh107CorridorCache();
        const normCached = cached ? normalizeCorridorCollection(cached.doc, Date.now()) : null;
        if (normCached?.ok) {
          setRawDoc(normCached);
          setCachedSavedAt(cached.savedAt);
          setLoadError(null);
        } else {
          setRawDoc(null);
          setCachedSavedAt(null);
          setLoadError(res.error || 'network_error');
        }
      } else {
        saveNh107CorridorCache(toRawCorridorDoc(res, res.context));
        setRawDoc(res);
        setCachedSavedAt(null);
      }
      setNowMs(Date.now());
    } catch (err) {
      if (signal?.aborted || err?.name === 'AbortError') return;
      const cached = loadNh107CorridorCache();
      const normCached = cached ? normalizeCorridorCollection(cached.doc, Date.now()) : null;
      if (normCached?.ok) {
        setRawDoc(normCached);
        setCachedSavedAt(cached.savedAt);
        setLoadError(null);
      } else {
        setRawDoc(null);
        setCachedSavedAt(null);
        setLoadError('network_error');
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    fetchNh107Segments({ signal: controller.signal, nowMs: Date.now() })
      .then((res) => {
        if (!active || controller.signal.aborted) return;
        if (!res.ok) {
          const cached = loadNh107CorridorCache();
          const normCached = cached ? normalizeCorridorCollection(cached.doc, Date.now()) : null;
          if (normCached?.ok) {
            setRawDoc(normCached);
            setCachedSavedAt(cached.savedAt);
            setLoadError(null);
          } else {
            setRawDoc(null);
            setCachedSavedAt(null);
            setLoadError(res.error || 'network_error');
          }
        } else {
          saveNh107CorridorCache(toRawCorridorDoc(res, res.context));
          setRawDoc(res);
          setCachedSavedAt(null);
          setLoadError(null);
        }
        setNowMs(Date.now());
      })
      .catch((err) => {
        if (!active || controller.signal.aborted || err?.name === 'AbortError') return;
        const cached = loadNh107CorridorCache();
        const normCached = cached ? normalizeCorridorCollection(cached.doc, Date.now()) : null;
        if (normCached?.ok) {
          setRawDoc(normCached);
          setCachedSavedAt(cached.savedAt);
          setLoadError(null);
        } else {
          setRawDoc(null);
          setCachedSavedAt(null);
          setLoadError('network_error');
        }
      })
      .finally(() => {
        if (active && !controller.signal.aborted) setLoading(false);
      });

    const tick = setInterval(() => setNowMs(Date.now()), 60000);
    return () => {
      active = false;
      controller.abort();
      if (detailAbortRef.current) detailAbortRef.current.abort();
      clearInterval(tick);
    };
  }, []);

  const handleSelectSegment = useCallback(async (segmentId) => {
    if (detailAbortRef.current) {
      detailAbortRef.current.abort();
      detailAbortRef.current = null;
    }
    const cleanId = String(segmentId || '').trim();
    if (!cleanId) {
      setSelectedId(null);
      setSelectedDetail(null);
      setDetailError(null);
      return;
    }
    setSelectedId(cleanId);
    setDetailError(null);
    setDetailLoading(true);
    const controller = new AbortController();
    detailAbortRef.current = controller;
    try {
      const res = await fetchNh107SegmentById(cleanId, { signal: controller.signal, nowMs: Date.now() });
      if (controller.signal.aborted) return;
      if (!res.ok) {
        setSelectedDetail(null);
        setDetailError(res.error || 'network_error');
      } else {
        setSelectedDetail(res);
      }
      setNowMs(Date.now());
    } catch (err) {
      if (controller.signal.aborted || err?.name === 'AbortError') return;
      setSelectedDetail(null);
      setDetailError('network_error');
    } finally {
      if (!controller.signal.aborted) setDetailLoading(false);
    }
  }, []);

  // Re-evaluate context & expiry against the ticking clock without altering verified status rules.
  const resolvedContext = useMemo(() => {
    if (!rawDoc?.context) return resolveNh107Context(null, nowMs);
    const rawCtx = {
      status: rawDoc.context.status,
      forecast_window: rawDoc.context.forecastWindow,
      start_ist: rawDoc.context.startIst,
      end_ist: rawDoc.context.endIst,
      requested_utc: rawDoc.context.requestedUtc,
      source: rawDoc.context.source,
    };
    return resolveNh107Context(rawCtx, nowMs);
  }, [rawDoc, nowMs]);

  const corridor = useMemo(() => {
    if (!rawDoc) return null;
    const norm = normalizeCorridorCollection(toRawCorridorDoc(rawDoc, resolvedContext), nowMs);
    return norm.ok ? norm : null;
  }, [rawDoc, resolvedContext, nowMs]);

  const filteredGeoJson = useMemo(() => {
    if (!corridor) return null;
    if (legFilter === 'ALL') return corridor;
    return {
      ...corridor,
      features: corridor.features.filter((f) => f.properties.leg === legFilter),
    };
  }, [corridor, legFilter]);

  const activeFeature = useMemo(() => {
    if (selectedDetail?.feature) return selectedDetail.feature;
    if (!selectedId || !corridor) return null;
    return corridor.features.find((f) => f.id === selectedId) || null;
  }, [selectedDetail, selectedId, corridor]);

  const activeWeather = useMemo(() => {
    if (!activeFeature) return null;
    const rawW = activeFeature.properties.weather;
    if (!rawW) return { status: 'unavailable' };
    if (rawW.status === 'available') {
      return normalizeWeatherSnapshot(
        {
          status: 'available',
          precipitation_mm: rawW.precipitationMm,
          snowfall_cm: rawW.snowfallCm,
          peak_sampled_wind_kmh: rawW.peakWindKmh,
          peak_gust_kmh: rawW.peakGustKmh,
          grid_km: rawW.gridKm,
          grid_lat: rawW.gridLat,
          grid_lon: rawW.gridLon,
        },
        resolvedContext
      );
    }
    return normalizeWeatherSnapshot(rawW, resolvedContext);
  }, [activeFeature, resolvedContext]);

  const snapshotWindowStr = formatIstWindow(resolvedContext.startIst, resolvedContext.endIst, lang);

  return (
    <section className="raksha-card p-5 space-y-4 border-2 border-slate-300">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Eye className="w-4 h-4 text-slate-700" />
            <h2 className="text-base font-extrabold text-[#202124]">{t(lang, 'nh107_title')}</h2>
            <span className="px-2 py-0.5 rounded-full bg-slate-800 text-white text-[10px] font-extrabold uppercase">
              {t(lang, 'nh107_preview_badge')}
            </span>
          </div>
          <p className="text-[11px] text-[#737373] leading-relaxed">
            {t(lang, 'nh107_preview_notice')}
          </p>
        </div>
        <button
          type="button"
          onClick={() => loadCorridor()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#F0E5DD] text-xs font-bold text-[#202124] hover:border-[#F6B17A] disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>{t(lang, 'nh107_refresh')}</span>
        </button>
      </div>

      <div className="text-[10px] font-semibold text-slate-600 bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 flex items-center gap-1.5">
        <Info className="w-3.5 h-3.5 shrink-0" />
        <span>{t(lang, 'nh107_separate_note')}</span>
      </div>

      {cachedSavedAt && (
        <div role="status" className="p-2.5 rounded-xl bg-amber-50 border border-amber-300 text-[11px] text-amber-950 font-semibold">
          {t(lang, 'offline_cached_corridor_banner')} {formatRoadUpdatedAt(cachedSavedAt, { lang, nowMs })}. {t(lang, 'offline_cached_expiry_note')}
        </div>
      )}

      {loadError ? (
        <div role="alert" className="p-3.5 rounded-2xl bg-red-50 border border-red-200 text-xs text-red-900 font-semibold flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{t(lang, errorKeyFor(loadError))}</span>
        </div>
      ) : loading && !corridor ? (
        <div className="p-6 text-center text-xs text-[#737373]">Loading NH107 preview…</div>
      ) : corridor ? (
        <>
          {/* Conservative Leg Summaries (never OPEN if any segment is not verified OPEN) */}
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              onClick={() => setLegFilter('ALL')}
              className={`px-2.5 py-1 rounded-xl border font-bold text-[11px] ${
                legFilter === 'ALL'
                  ? 'bg-[#202124] text-white border-[#202124]'
                  : 'bg-white text-[#202124] border-[#F0E5DD]'
              }`}
            >
              {t(lang, 'nh107_all_legs')} ({corridor.segmentCount} {t(lang, 'nh107_segments_loaded')}, {corridor.bridgeCount} {t(lang, 'nh107_bridges')})
            </button>
            {corridor.legSummaries.map((leg) => (
              <button
                key={leg.leg}
                type="button"
                onClick={() => setLegFilter(leg.leg)}
                className={`px-2.5 py-1 rounded-xl border font-bold text-[11px] inline-flex items-center gap-1.5 ${
                  legFilter === leg.leg
                    ? 'bg-slate-800 text-white border-slate-900'
                    : 'bg-white text-[#202124] border-[#F0E5DD]'
                }`}
              >
                <span>{leg.leg} ({leg.count})</span>
                <span className={`px-1.5 py-0.5 rounded text-[9px] font-extrabold border ${BADGE_CLASSES[leg.status] || BADGE_CLASSES.UNKNOWN}`}>
                  {statusLabel(leg.status, lang)}
                </span>
              </button>
            ))}
          </div>

          {/* Context Snapshot Status Banner */}
          {resolvedContext.status === 'missing' && (
            <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-900 font-semibold">
              {t(lang, 'nh107_context_missing')}
            </div>
          )}
          {resolvedContext.status === 'invalid' && (
            <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-[11px] text-red-900 font-semibold">
              {t(lang, 'nh107_context_invalid')}
            </div>
          )}
          {resolvedContext.status === 'loaded' && resolvedContext.isExpired && (
            <div role="alert" className="p-2.5 rounded-xl bg-amber-50 border border-amber-300 text-[11px] text-amber-950 font-semibold">
              {t(lang, 'nh107_weather_expired')} {snapshotWindowStr ? `(${t(lang, 'nh107_snapshot_window')}: ${snapshotWindowStr})` : ''}
            </div>
          )}
          {resolvedContext.status === 'loaded' && !resolvedContext.isExpired && (
            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-[11px] text-slate-700">
              <b>{t(lang, 'nh107_snapshot_label')}</b>
              {snapshotWindowStr ? ` · ${t(lang, 'nh107_snapshot_window')}: ${snapshotWindowStr}` : ''}
            </div>
          )}

          {/* Existing MapView with NH107 GeoJSON LineString Layer */}
          <div className="h-72 sm:h-80 w-full rounded-2xl overflow-hidden border border-[#F0E5DD]">
            <MapView
              regionCenter={NH107_CENTER_LON_LAT}
              corridorGeoJson={filteredGeoJson}
              selectedSegmentId={selectedId}
              onSelectCorridorSegment={handleSelectSegment}
              fitToRegionOnly={true}
              lang={lang}
            />
          </div>

          <div className="text-[10px] text-[#737373] leading-snug">
            {t(lang, 'nh107_attribution')}
            {corridor.osmBaseTime ? ` · OSM: ${corridor.osmBaseTime}` : ''}
          </div>

          {/* Segment Selector Dropdown (accessible fallback alongside map click) */}
          <div className="space-y-1">
            <select
              aria-label={t(lang, 'nh107_title')}
              value={selectedId || ''}
              onChange={(e) => handleSelectSegment(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-[#FFF9F5] border border-[#F0E5DD] text-xs font-mono text-[#202124]"
            >
              <option value="">{t(lang, 'nh107_select_prompt')}</option>
              {(filteredGeoJson?.features || []).map((f) => (
                <option key={f.id} value={f.id}>
                  {f.id} · {f.properties.leg} · {statusLabel(f.properties.effective_status, lang)}
                  {f.properties.bridge_tag === 'yes' ? ` · ${t(lang, 'nh107_bridge_yes')}` : ''}
                </option>
              ))}
            </select>
          </div>

          {/* Selected Segment Detail Panel */}
          {detailLoading && (
            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600">
              {t(lang, 'nh107_loading_segment')}
            </div>
          )}

          {detailError && (
            <div role="alert" className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-900 font-semibold">
              {t(lang, errorKeyFor(detailError))}
            </div>
          )}

          {activeFeature && !detailLoading && (
            <div className="p-4 rounded-2xl bg-[#FFF9F5] border border-[#F0E5DD] space-y-3 text-xs">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="font-mono font-bold text-[#202124]">{activeFeature.id}</div>
                  <div className="text-[11px] text-[#737373]">
                    {activeFeature.properties.leg}
                    {activeFeature.properties.length_m != null && ` · ${t(lang, 'nh107_length')}: ${Math.round(activeFeature.properties.length_m)} m`}
                    {' · '}
                    {activeFeature.properties.bridge_tag === 'yes'
                      ? t(lang, 'nh107_bridge_yes')
                      : activeFeature.properties.bridge_tag === 'no'
                      ? t(lang, 'nh107_bridge_no')
                      : t(lang, 'nh107_bridge_unknown')}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="px-2 py-0.5 rounded-full bg-slate-800 text-white text-[9px] font-extrabold uppercase">
                    {t(lang, 'nh107_preview_badge')}
                  </span>
                  <span
                    className={`px-2.5 py-0.5 rounded-full border text-[11px] font-extrabold ${
                      BADGE_CLASSES[activeFeature.properties.effective_status] || BADGE_CLASSES.UNKNOWN
                    }`}
                  >
                    {statusLabel(activeFeature.properties.effective_status, lang)}
                  </span>
                </div>
              </div>

              {activeFeature.properties.effective_status === 'UNKNOWN' && (
                <div className="p-2.5 rounded-xl bg-slate-100 border border-slate-300 text-slate-900 font-bold text-xs">
                  {t(lang, 'nh107_unverified_access')}
                  {activeFeature.properties.reason ? ` — ${activeFeature.properties.reason}` : ''}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {/* Terrain Box */}
                <div className="p-3 rounded-xl bg-white border border-[#F0E5DD] space-y-1.5">
                  <div className="font-bold text-[#202124] flex items-center gap-1.5">
                    <Mountain className="w-3.5 h-3.5 text-[#E87532]" />
                    <span>Copernicus GLO-90</span>
                  </div>
                  {activeFeature.properties.terrain?.status === 'available' ? (
                    <div className="space-y-0.5 text-[11px] text-[#202124] font-mono">
                      <div>{t(lang, 'nh107_elevation')}: <b>{activeFeature.properties.terrain.elevationM ?? '—'} m</b></div>
                      <div>
                        {t(lang, 'nh107_slope')}:{' '}
                        <b>
                          {activeFeature.properties.terrain.slopeDeg != null
                            ? `${activeFeature.properties.terrain.slopeDeg.toFixed(1)}°`
                            : '—'}
                        </b>
                      </div>
                      <div>{t(lang, 'nh107_relief')}: <b>{activeFeature.properties.terrain.localReliefM ?? '—'} m</b></div>
                    </div>
                  ) : (
                    <div className="text-[11px] text-[#737373]">{t(lang, 'nh107_terrain_unavailable')}</div>
                  )}
                </div>

                {/* Weather Snapshot Box */}
                <div className="p-3 rounded-xl bg-white border border-[#F0E5DD] space-y-1.5">
                  <div className="font-bold text-[#202124] flex items-center gap-1.5">
                    <CloudRain className="w-3.5 h-3.5 text-sky-600" />
                    <span>{t(lang, 'nh107_snapshot_label')}</span>
                  </div>
                  {activeWeather?.status === 'available' ? (
                    <div className="space-y-0.5 text-[11px] text-[#202124] font-mono">
                      <div>{t(lang, 'nh107_precip')}: <b>{activeWeather.precipitationMm ?? '—'} mm</b></div>
                      <div>{t(lang, 'nh107_snow')}: <b>{activeWeather.snowfallCm ?? '—'} cm</b></div>
                      <div>{t(lang, 'nh107_wind')}: <b>{activeWeather.peakWindKmh ?? '—'} km/h</b></div>
                      <div>{t(lang, 'nh107_gust')}: <b>{activeWeather.peakGustKmh ?? '—'} km/h</b></div>
                      {activeWeather.gridKm != null && (
                        <div className="text-[10px] text-[#737373]">{t(lang, 'nh107_grid_dist')}: {activeWeather.gridKm} km</div>
                      )}
                    </div>
                  ) : activeWeather?.status === 'expired' ? (
                    <div className="text-[11px] font-semibold text-amber-900">
                      {t(lang, 'nh107_weather_expired')}
                      {snapshotWindowStr ? ` (${snapshotWindowStr})` : ''}
                    </div>
                  ) : activeWeather?.status === 'invalid' ? (
                    <div className="text-[11px] font-semibold text-red-700">{t(lang, 'nh107_context_invalid')}</div>
                  ) : (
                    <div className="text-[11px] text-[#737373]">{t(lang, 'nh107_weather_unavailable')}</div>
                  )}
                </div>
              </div>

              <div className="text-[10px] font-semibold text-[#737373]">
                {t(lang, 'nh107_no_access_note')}
              </div>
            </div>
          )}
        </>
      ) : null}
    </section>
  );
}

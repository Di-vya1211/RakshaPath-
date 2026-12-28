import Hospitals from './Hospitals';
import React, { useState, useEffect } from 'react';
import {
  PhoneCall,
  AlertTriangle,
  Building2,
  Compass,
  FileWarning,
  ArrowRight,
  Home,
  Mountain,
} from 'lucide-react';
import MapView from './MapView';
import CivilianSafetyCard from './CivilianSafetyCard';
import { VEHICLE_PROFILES } from '../api/embeddedEngine';
import { api } from '../api/client';
import { getDisplayEta, getRouteState, haversineKm } from '../api/reportUtils';
import { t } from '../api/i18n';
import { resolveHospitalCapacity, resolveShelterCapacity } from '../api/facilityStatus.mjs';

export default function CitizenPortalView({
  focusSection = 'alerts',
  currentCityId,
  selectedState,
  selectedDistrict,
  routeData,
  hospitals,
  fleet,
  incidents,
  mapCenter,
  originCoords,
  destCoords,
  originName,
  destName,
  onOpenSOS,
  onGeolocate,
  disasterType,
  onFindRouteView,
  onOpenReportsView,
  onOpenRoadStatus = null,
  lang = 'en',
}) {
  const [safetySummary, setSafetySummary] = useState(null);
  const [shelters, setShelters] = useState([]);
  const [searchOtherAreas, setSearchOtherAreas] = useState(false);
  const [clockMs, setClockMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setClockMs(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);

  const refCoords = React.useMemo(() => {
    if (Array.isArray(originCoords) && originCoords.length >= 2) return originCoords;
    if (Array.isArray(mapCenter) && mapCenter.length >= 2) return mapCenter;
    return null;
  }, [originCoords, mapCenter]);

  useEffect(() => {
    let active = true;
    async function loadPublicSafety() {
      const [sum, sh] = await Promise.all([
        api.getCivilianSafetySummary(currentCityId, disasterType),
        api.getShelters(currentCityId),
      ]);
      if (active) {
        setSafetySummary(sum);
        setShelters(sh);
      }
    }
    loadPublicSafety();
    return () => {
      active = false;
    };
  }, [currentCityId, disasterType]);

  const emergencyHotlines = [
    { number: '112', label: 'National Emergency ERSS', desc: 'Police, fire & rescue dispatch', badge: '24/7 TOLL FREE', btn: 'bg-red-600 hover:bg-red-700' },
    { number: '108', label: 'Free Ambulance Service', desc: 'Immediate emergency medical dispatch', badge: 'AMBULANCE', btn: 'bg-[#F28C45] hover:bg-[#E87532]' },
    { number: '1078', label: 'NDMA Disaster Control', desc: 'Disaster management helpline', badge: 'RESCUE HELPLINE', btn: 'bg-[#202124] hover:bg-black' },
  ];

  // Strictly filter hospitals & shelters to the active city/district & sort by distance
  const regionHospitals = React.useMemo(() => {
    const list = Array.isArray(hospitals) ? hospitals : [];
    const withDist = list.map((h) => {
      const dist =
        refCoords && h.lat != null && h.lon != null
          ? haversineKm(h.lat, h.lon, refCoords[1], refCoords[0])
          : null;
      return { ...h, distanceKm: dist };
    });
    const filtered = searchOtherAreas
      ? withDist
      : withDist.filter((h) => {
          const districtMatch =
            h.district &&
            selectedDistrict &&
            String(h.district).toLowerCase() === String(selectedDistrict).toLowerCase();
          const withinRange = h.distanceKm != null && h.distanceKm <= 35;
          return districtMatch || withinRange;
        });
    return filtered.sort((a, b) => (a.distanceKm ?? 9999) - (b.distanceKm ?? 9999));
  }, [hospitals, selectedDistrict, refCoords, searchOtherAreas]);

  const regionShelters = React.useMemo(() => {
    const list = Array.isArray(shelters) ? shelters : [];
    const withDist = list.map((s) => {
      const dist =
        refCoords && s.lat != null && s.lon != null
          ? haversineKm(s.lat, s.lon, refCoords[1], refCoords[0])
          : null;
      return { ...s, distanceKm: dist };
    });
    const filtered = searchOtherAreas
      ? withDist
      : withDist.filter((s) => {
          const districtMatch =
            s.district &&
            selectedDistrict &&
            String(s.district).toLowerCase() === String(selectedDistrict).toLowerCase();
          const withinRange = s.distanceKm != null && s.distanceKm <= 35;
          return districtMatch || withinRange;
        });
    return filtered.sort((a, b) => (a.distanceKm ?? 9999) - (b.distanceKm ?? 9999));
  }, [shelters, selectedDistrict, refCoords, searchOtherAreas]);

  return (
    <div className="flex-1 overflow-y-auto bg-[#FFF9F5] text-[#202124] font-sans pb-24 md:pb-12">
      <div className="raksha-peach-banner border-b border-[#F0E5DD] px-4 sm:px-8 py-6">
        <div className="max-w-7xl mx-auto flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
          <div>
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white border border-[#F0E5DD] text-[11px] font-bold uppercase tracking-wider text-[#E87532]">
              <span className="w-2 h-2 rounded-full bg-[#F28C45] animate-pulse" />
              {focusSection === 'alerts' ? 'Safety alerts' : 'Emergency facilities'}
            </span>
            <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-[#202124] mt-2">
              {selectedDistrict} {focusSection === 'alerts' ? 'hazard advisories' : 'hospitals and shelters'}
            </h1>
            <p className="text-xs sm:text-sm text-[#737373] mt-1 max-w-2xl">
              {focusSection === 'alerts' ? 'Check the source and time of each warning.' : 'Confirm availability directly before travelling.'}
            </p>
          </div>
          <div className="flex items-center gap-2.5 flex-wrap">
            {onOpenRoadStatus && (
              <button
                type="button"
                onClick={onOpenRoadStatus}
                className="px-4 py-2.5 rounded-2xl bg-white border border-[#F0E5DD] hover:border-[#F28C45] text-[#202124] font-bold text-xs flex items-center gap-2 transition"
              >
                <Mountain className="w-4 h-4 text-[#E87532]" />
                <span>{t(lang, 'road_status_title')}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => (onFindRouteView ? onFindRouteView() : onGeolocate?.())}
              className="px-4 py-2.5 rounded-2xl raksha-btn-primary font-bold text-xs flex items-center gap-2"
            >
              <Compass className="w-4 h-4" />
              <span>Find Safe Route</span>
            </button>
          </div>
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-4 sm:px-8 py-5">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {emergencyHotlines.map((h) => (
            <div key={h.number} className="raksha-card p-4 flex items-center justify-between gap-3">
              <div>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-[#FCE9DD] text-[#E87532]">
                  {h.badge}
                </span>
                <div className="text-sm font-bold text-[#202124] mt-1.5">{h.label}</div>
                <div className="text-[11px] text-[#737373]">{h.desc}</div>
              </div>
              <a
                href={`tel:${h.number}`}
                className={`px-4 py-2.5 rounded-xl text-white font-extrabold text-sm font-mono flex items-center gap-1.5 shrink-0 transition ${h.btn}`}
              >
                <PhoneCall className="w-4 h-4" />
                <span>{h.number}</span>
              </a>
            </div>
          ))}
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-4 sm:px-8 pb-8">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className={`${focusSection === 'nearby' ? 'hidden' : 'lg:col-span-12'} space-y-4`}>
            <div className="raksha-card p-4 space-y-2.5">
              <div className="font-bold text-sm text-[#202124] flex items-center justify-between">
                <span className="flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-[#E87532]" />
                  Active Alerts &amp; Warnings ({safetySummary?.nearby_warnings?.length || 0})
                </span>
                <span className="text-[11px] text-[#737373]">
                  Risk level: <b className="text-[#202124] uppercase">{safetySummary?.nearby_warnings?.length > 0 ? safetySummary.local_risk_level : 'Unknown (no trigger)'}</b>
                </span>
              </div>
              {safetySummary?.nearby_warnings?.length > 0 ? (
                <div className="space-y-2 text-xs">
                  {safetySummary.nearby_warnings.slice(0, 4).map((w) => (
                    <div key={w.alert_id} className="p-3 rounded-xl bg-orange-50 border border-orange-200">
                      <span className="font-bold text-[#202124]">{w.affected_corridor}:</span>{' '}
                      <span className="text-[#737373]">{w.summary}</span>{' '}
                      <span className="text-emerald-700 font-semibold">({w.recommended_alternative_route})</span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-[#737373]">
                  No active predictive corridor closure alerts in {selectedDistrict} right now.
                </p>
              )}
            </div>

            <div className="raksha-card overflow-hidden">
              <div className="px-4 py-3 bg-[#FFF9F5] border-b border-[#F0E5DD] flex items-center justify-between text-xs">
                <span className="font-bold text-[#202124]">Area map ({selectedDistrict})</span>
                <span className="text-[11px] text-[#E87532] font-semibold">Route: {originName}</span>
              </div>
              <div className="h-80 sm:h-96 relative">
                <MapView
                  regionCenter={mapCenter}
                  routeData={routeData}
                  hospitals={regionHospitals}
                  fleet={fleet}
                  incidents={incidents}
                  originCoords={originCoords}
                  destCoords={destCoords}
                  originName={originName}
                  destName={destName}
                  vehicleProfile={VEHICLE_PROFILES.car}
                  fitToRegionOnly={true}
                  lang={lang}
                />
              </div>
            </div>

            <CivilianSafetyCard
              recommendation={
                routeData
                  ? {
                      primary_route: {
                        travel_time_min: getDisplayEta(routeData, 'car'),
                        total_length_km: routeData.safe_corridor?.total_distance_km ?? null,
                        status_reason: getRouteState(routeData, 'car').reason,
                        segments: routeData.safe_corridor?.segments || [],
                      },
                      assigned_hospital: {
                        name: regionHospitals[0]?.name || destName,
                        beds_trauma_avail: resolveHospitalCapacity(regionHospitals[0], clockMs, lang).bedsTrauma,
                        beds_icu_avail: resolveHospitalCapacity(regionHospitals[0], clockMs, lang).bedsIcu,
                        beds_general_avail: resolveHospitalCapacity(regionHospitals[0], clockMs, lang).bedsGeneral,
                      },
                    }
                  : null
              }
              disasterType={disasterType || 'flood'}
              onOpenSOS={onOpenSOS}
            />
          </div>

          <div className={`${focusSection === 'alerts' ? 'hidden' : 'lg:col-span-12'} space-y-5`}>
            <div className="raksha-card p-5 space-y-3">
              <div className="flex items-center justify-between border-b border-[#F0E5DD] pb-2.5 gap-2 flex-wrap">
                <div className="flex items-center gap-2">
                  <Home className="w-5 h-5 text-[#F28C45]" />
                  <div>
                    <h3 className="text-sm font-bold text-[#202124]">{t(lang, 'fac_shelter_title')}</h3>
                    <div className="text-[10px] text-[#737373]">{t(lang, 'fac_expiry_rule')}</div>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSearchOtherAreas((v) => !v)}
                    className="text-[10px] font-bold text-[#E87532] hover:underline"
                  >
                    {searchOtherAreas ? 'Nearby only' : 'Search other areas'}
                  </button>
                  <span className="text-[10px] px-2.5 py-0.5 rounded-full bg-amber-50 text-amber-900 border border-amber-200 font-bold">
                    {regionShelters.length} LISTED
                  </span>
                </div>
              </div>
              {regionShelters.length === 0 ? (
                <div className="text-xs text-[#737373]">{t(lang, 'fac_no_shelters')}</div>
              ) : (
                <div className="space-y-2.5">
                  {regionShelters.map((sh) => {
                    const sc = resolveShelterCapacity(sh, clockMs, lang);
                    return (
                      <div key={sh.id} className="p-3 rounded-2xl bg-[#FFF9F5] border border-[#F0E5DD] text-xs space-y-1.5">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <span className="font-bold text-[#202124]">{sh.name}</span>
                            <div className="text-[11px] text-[#737373]">
                              {sh.address || sh.district || t(lang, 'fac_unknown')}
                              {sh.distanceKm != null && ` • ${sh.distanceKm.toFixed(1)} km`}
                            </div>
                          </div>
                          <span
                            className={`px-2 py-0.5 rounded-lg text-[10px] font-extrabold border uppercase shrink-0 ${
                              sc.isVerifiedLive
                                ? 'bg-emerald-100 text-emerald-900 border-emerald-300'
                                : 'bg-amber-100 text-amber-950 border-amber-400'
                            }`}
                          >
                            {sc.isDemo ? t(lang, 'fac_demo_badge') : sc.isExpired ? t(lang, 'fac_expired_badge') : sc.statusLabel}
                          </span>
                        </div>

                        <div className="text-[11px] text-[#202124]">
                          {t(lang, 'fac_status')}: <b>{sc.statusLabel}</b> • {t(lang, 'fac_capacity')}:{' '}
                          <b>{sc.capacityAvailable}</b> / {sc.capacityTotal}
                        </div>

                        {!sc.isVerifiedLive && (
                          <div className="text-[11px] font-semibold text-amber-900 bg-amber-50 border border-amber-200 px-2.5 py-1.5 rounded-xl">
                            {t(lang, 'fac_shelter_unknown_note')}
                          </div>
                        )}

                        <div className="text-[10px] text-[#737373] space-y-0.5">
                          <div>{t(lang, 'fac_source')}: <b>{sc.sourceLabel}</b></div>
                          <div>{t(lang, 'fac_last_updated')}: <b>{sc.lastUpdatedLabel}</b></div>
                          <div>{t(lang, 'fac_call_to_confirm')}</div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px]">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {sc.phone.showCallButton ? (
                              <a
                                href={`tel:${sc.phone.number}`}
                                className="px-2.5 py-1 rounded-lg bg-white border border-[#F0E5DD] text-[#202124] font-bold hover:border-[#F28C45]"
                              >
                                {t(lang, 'fac_call_facility')} {sc.phone.number}
                              </a>
                            ) : (
                              <span className="px-2 py-0.5 rounded bg-white border border-amber-200 text-amber-900 text-[10px] font-semibold">
                                {sc.phone.hasNumber ? `${sc.phone.number} (${t(lang, 'fac_phone_unverified')})` : t(lang, 'fac_phone_unverified')}
                              </span>
                            )}
                            <a href="tel:112" className="px-2.5 py-1 rounded-lg bg-red-600 text-white font-bold">
                              {t(lang, 'fac_call_112')}
                            </a>
                            <a href="tel:108" className="px-2.5 py-1 rounded-lg bg-white border border-red-200 text-red-700 font-bold">
                              {t(lang, 'fac_call_108')}
                            </a>
                          </div>
                          {onFindRouteView && (
                            <button
                              type="button"
                              onClick={() => onFindRouteView(sh)}
                              className="px-2.5 py-1 rounded-lg bg-[#FCE9DD] text-[#E87532] font-bold hover:bg-[#F6B17A]/40"
                            >
                              {t(lang, 'fac_navigate')}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <Hospitals city={currentCityId} lang={lang} />
            {/* Hospitals with prominent DEMO / UNVERIFIED label & strict 1 h bed expiry */}
            <div className="raksha-card p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-[#F0E5DD] pb-3 gap-2 flex-wrap">
                <div className="flex items-center gap-2">
                  <Building2 className="w-5 h-5 text-[#F28C45]" />
                  <div>
                    <h3 className="text-sm font-bold text-[#202124]">{t(lang, 'fac_hospitals_title')}</h3>
                    <div className="text-[10px] text-[#737373]">{t(lang, 'fac_expiry_rule')}</div>
                  </div>
                </div>
                <span className="text-xs px-3 py-1 rounded-lg bg-amber-100 text-amber-950 border border-amber-400 font-extrabold">
                  {regionHospitals.some((h) => resolveHospitalCapacity(h, clockMs, lang).isVerifiedLive)
                    ? t(lang, 'fac_live_hmis')
                    : t(lang, 'fac_demo_badge')}
                </span>
              </div>
              {regionHospitals.length === 0 ? (
                <div className="text-xs text-[#737373]">{t(lang, 'fac_no_hospitals')}</div>
              ) : (
                <div className="space-y-3">
                  {regionHospitals.slice(0, 6).map((h) => {
                    const hc = resolveHospitalCapacity(h, clockMs, lang);
                    return (
                      <div key={h.id || h.name} className="p-3.5 rounded-2xl bg-[#FFF9F5] border border-[#F0E5DD] space-y-2 text-xs">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="text-xs font-bold text-[#202124]">{h.name}</div>
                            <div className="text-[11px] text-[#737373]">
                              {h.address || h.district || t(lang, 'fac_unknown')}
                              {h.distanceKm != null && ` • ${h.distanceKm.toFixed(1)} km (~${Math.max(3, Math.round(h.distanceKm * 2.5))} min)`}
                            </div>
                          </div>
                          <span
                            className={`text-[10px] font-bold px-2 py-0.5 rounded-full border shrink-0 ${
                              hc.isVerifiedLive
                                ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                                : 'bg-amber-100 border-amber-300 text-amber-950'
                            }`}
                          >
                            {hc.isDemo ? t(lang, 'fac_demo_badge') : hc.isExpired ? t(lang, 'fac_expired_badge') : hc.isVerifiedLive ? t(lang, 'fac_live_hmis') : t(lang, 'fac_unknown')}
                          </span>
                        </div>

                        {hc.isVerifiedLive ? (
                          <div className="grid grid-cols-3 gap-2 pt-1 text-center font-mono">
                            <div className="p-1.5 rounded-xl bg-white border border-[#F0E5DD]">
                              <span className="text-[9px] text-[#737373] block uppercase">{t(lang, 'fac_trauma')}</span>
                              <span className="text-xs font-bold text-emerald-700">{hc.bedsTrauma}</span>
                            </div>
                            <div className="p-1.5 rounded-xl bg-white border border-[#F0E5DD]">
                              <span className="text-[9px] text-[#737373] block uppercase">{t(lang, 'fac_icu')}</span>
                              <span className="text-xs font-bold text-[#E87532]">{hc.bedsIcu}</span>
                            </div>
                            <div className="p-1.5 rounded-xl bg-white border border-[#F0E5DD]">
                              <span className="text-[9px] text-[#737373] block uppercase">{t(lang, 'fac_general')}</span>
                              <span className="text-xs font-bold text-[#202124]">{hc.bedsGeneral}</span>
                            </div>
                          </div>
                        ) : (
                          <div className="text-[11px] font-semibold text-amber-900 bg-amber-50 border border-amber-200 px-2.5 py-1.5 rounded-xl">
                            {t(lang, 'fac_beds_unavailable_note')}
                          </div>
                        )}

                        <div className="text-[10px] text-[#737373] space-y-0.5">
                          <div>{t(lang, 'fac_source')}: <b>{hc.sourceLabel}</b></div>
                          <div>{t(lang, 'fac_last_updated')}: <b>{hc.lastUpdatedLabel}</b></div>
                          <div>{t(lang, 'fac_ambulance')}: <b>{hc.ambulanceAvailable}</b> • {t(lang, 'fac_call_to_confirm')}</div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px]">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {hc.phone.showCallButton ? (
                              <a
                                href={`tel:${hc.phone.number}`}
                                className="px-2.5 py-1 rounded-lg bg-white border border-[#F0E5DD] text-[#202124] font-bold hover:border-[#F28C45]"
                              >
                                {t(lang, 'fac_call_facility')} {hc.phone.number}
                              </a>
                            ) : (
                              <span className="px-2 py-0.5 rounded bg-white border border-amber-200 text-amber-900 text-[10px] font-semibold">
                                {hc.phone.hasNumber ? `${hc.phone.number} (${t(lang, 'fac_phone_unverified')})` : t(lang, 'fac_phone_unverified')}
                              </span>
                            )}
                            <a href="tel:112" className="px-2.5 py-1 rounded-lg bg-red-600 text-white font-bold">
                              {t(lang, 'fac_call_112')}
                            </a>
                            <a href="tel:108" className="px-2.5 py-1 rounded-lg bg-white border border-red-200 text-red-700 font-bold">
                              {t(lang, 'fac_call_108')}
                            </a>
                          </div>
                          {onFindRouteView && (
                            <button
                              type="button"
                              onClick={() => onFindRouteView(h)}
                              className="px-2.5 py-1 rounded-lg bg-[#FCE9DD] text-[#E87532] font-bold hover:bg-[#F6B17A]/40"
                            >
                              {t(lang, 'fac_navigate')}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* De-duplicated Hazard Report Link (Issue 21) */}
            <div className="raksha-card p-5 space-y-3">
              <div className="flex items-center gap-2 text-[#E87532]">
                <FileWarning className="w-5 h-5" />
                <h3 className="text-sm font-bold text-[#202124]">Report a Flooded or Blocked Road</h3>
              </div>
              <p className="text-xs text-[#737373]">
                Submit photos, voice notes, water depth, and GPS coordinates via the unified report center.
              </p>
              <button
                type="button"
                onClick={onOpenReportsView}
                className="w-full py-2.5 rounded-xl raksha-btn-primary text-xs font-bold flex items-center justify-center gap-2"
              >
                <span>Open Hazard Report Form</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

import React, { useEffect, useState } from 'react';
import { CloudRain } from 'lucide-react';
import { rainPoint } from '../api/rainPoint.mjs';
import { formatRainEstimate, normalizeRainPoint, rainCoordKey } from '../api/rainDisplay.mjs';
import { t } from '../api/i18n';

/**
 * Displays a daily point rainfall research estimate from /api/ml/rainfall.
 * Strictly informational: never influences road colours, route ranking, or safety alerts.
 */
export default function RainEstimateCard({ coords, label, lang = 'en', compact = false }) {
  const point = normalizeRainPoint(coords);
  const coordKey = rainCoordKey(coords);
  const lon = point ? point[0] : null;
  const lat = point ? point[1] : null;

  const [state, setState] = useState({ key: null, status: 'idle', data: null });

  useEffect(() => {
    if (!coordKey || lon === null || lat === null) {
      return undefined;
    }

    const controller = new AbortController();
    let active = true;

    rainPoint([lon, lat], { signal: controller.signal })
      .then((result) => {
        if (!active || controller.signal.aborted) return;
        if (!result) {
          setState({ key: coordKey, status: 'unavailable', data: null });
          return;
        }
        const formatted = formatRainEstimate(result.mm);
        if (formatted === null) {
          setState({ key: coordKey, status: 'unavailable', data: null });
          return;
        }
        setState({
          key: coordKey,
          status: 'available',
          data: { formatted, dateIST: result.dateIST },
        });
      })
      .catch((error) => {
        if (!active || controller.signal.aborted || error?.name === 'AbortError') return;
        setState({ key: coordKey, status: 'unavailable', data: null });
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [coordKey, lon, lat]);

  if (!coordKey) return null;

  // Never display a previous location's estimate while a new location is loading.
  const isCurrent = state.key === coordKey;
  const status = isCurrent ? state.status : 'loading';
  const data = isCurrent ? state.data : null;

  return (
    <div
      className={`rounded-xl bg-[#FFF9F5] border border-[#F0E5DD] text-[#202124] ${
        compact ? 'px-2.5 py-2' : 'px-3 py-2'
      } text-xs`}
      role="status"
      aria-live="polite"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#737373]">
            <CloudRain className="w-3.5 h-3.5 text-[#737373] shrink-0" aria-hidden="true" />
            <span className="truncate">{label}</span>
          </div>
          <div className="text-[10px] text-[#737373] mt-0.5 leading-snug">
            {t(lang, 'rain_research_estimate')}
            {status === 'available' && data?.dateIST ? ` • ${data.dateIST} IST` : ''}
          </div>
        </div>
        <div className="font-semibold text-[#202124] whitespace-nowrap text-right shrink-0">
          {status === 'loading'
            ? t(lang, 'rain_estimate_loading')
            : status === 'available' && data
            ? data.formatted
            : t(lang, 'rain_estimate_unavailable')}
        </div>
      </div>
    </div>
  );
}

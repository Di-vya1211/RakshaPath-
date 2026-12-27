/**
 * Resilient Browser Geolocation Helper for RakshaPath 3.0.
 * Tries high-accuracy GPS first, automatically falling back to network/Wi-Fi
 * positioning on laptops/desktops when high-accuracy times out or is unavailable,
 * and periodically re-probing high-accuracy GPS when signal conditions improve.
 * Never fabricates coordinates when permission is denied or unavailable.
 */

export const GPS_ACCURACY_GOOD_M = 25;
export const GPS_ACCURACY_FAIR_M = 80;
export const GPS_STALE_AFTER_MS = 30000;
export const GPS_HIGH_ACCURACY_RETRY_MS = 30000;

export async function getGeolocationPermissionState() {
  if (typeof navigator === 'undefined' || !navigator.geolocation) return 'unsupported';
  if (!navigator.permissions?.query) return 'prompt';
  try {
    const res = await navigator.permissions.query({ name: 'geolocation' });
    return res.state; // 'granted' | 'prompt' | 'denied'
  } catch {
    return 'prompt';
  }
}

export function subscribeGeolocationPermission(onChange) {
  if (typeof navigator === 'undefined' || !navigator.permissions?.query || typeof onChange !== 'function') {
    return () => {};
  }
  let active = true;
  let statusObj = null;
  const handler = () => {
    if (active && statusObj) onChange(statusObj.state);
  };
  navigator.permissions
    .query({ name: 'geolocation' })
    .then((res) => {
      if (!active) return;
      statusObj = res;
      onChange(res.state);
      if (typeof res.addEventListener === 'function') {
        res.addEventListener('change', handler);
      } else {
        res.onchange = handler;
      }
    })
    .catch(() => {});

  return () => {
    active = false;
    if (!statusObj) return;
    if (typeof statusObj.removeEventListener === 'function') {
      statusObj.removeEventListener('change', handler);
    } else if (statusObj.onchange === handler) {
      statusObj.onchange = null;
    }
  };
}

export function getGpsRecoveryHint(state) {
  switch (state) {
    case 'denied':
      return 'Open browser site settings (lock/settings icon in the address bar) → set Location to Allow, then tap Retry GPS.';
    case 'timeout':
      return 'Move outdoors or away from tall buildings, enable OS Location Services, and retry.';
    case 'unavailable':
      return 'Turn on device GPS / Location Services (or Wi-Fi positioning on desktop) and try again.';
    case 'unsupported':
      return 'This browser does not support Geolocation. Search or drop a pin to set your starting location.';
    default:
      return 'Check Location permission and signal, or search your location manually.';
  }
}

export function classifyGpsQuality({
  accuracy_m = null,
  timestamp = null,
  mode = 'high_accuracy',
  state = 'locked',
  nowMs = Date.now(),
} = {}) {
  if (['denied', 'unavailable', 'timeout', 'unsupported'].includes(state)) {
    return {
      level: state,
      label:
        state === 'denied'
          ? 'Permission denied'
          : state === 'timeout'
          ? 'Signal timeout'
          : state === 'unsupported'
          ? 'GPS unsupported'
          : 'Location unavailable',
      isWeak: true,
      isStale: true,
      ageSec: null,
      accuracy_m: null,
    };
  }

  const tsMs = typeof timestamp === 'string' ? Date.parse(timestamp) : Number(timestamp);
  const ageMs = Number.isFinite(tsMs) ? Math.max(0, nowMs - tsMs) : 0;
  const ageSec = Number.isFinite(tsMs) ? Math.round(ageMs / 1000) : null;
  const acc = accuracy_m != null && Number.isFinite(Number(accuracy_m)) ? Math.round(Number(accuracy_m)) : null;

  if (ageMs > GPS_STALE_AFTER_MS) {
    return {
      level: 'stale',
      label: `Stale GPS (${ageSec}s ago)`,
      isWeak: true,
      isStale: true,
      ageSec,
      accuracy_m: acc,
    };
  }

  if (acc != null && acc <= GPS_ACCURACY_GOOD_M && mode !== 'network_fallback') {
    return {
      level: 'good',
      label: `Strong GPS (±${acc}m)`,
      isWeak: false,
      isStale: false,
      ageSec,
      accuracy_m: acc,
    };
  }

  if (acc != null && acc <= GPS_ACCURACY_FAIR_M) {
    return {
      level: 'fair',
      label: mode === 'network_fallback' ? `Network/Wi-Fi (±${acc}m)` : `Fair GPS (±${acc}m)`,
      isWeak: false,
      isStale: false,
      ageSec,
      accuracy_m: acc,
    };
  }

  return {
    level: 'weak',
    label: acc != null ? `Weak GPS (±${acc}m)` : 'Weak GPS signal',
    isWeak: true,
    isStale: false,
    ageSec,
    accuracy_m: acc,
  };
}

function classifyGeoError(err) {
  if (!err) {
    return {
      state: 'unavailable',
      message: 'Location unavailable on this device.',
      recovery: getGpsRecoveryHint('unavailable'),
    };
  }
  if (err.code === 1) {
    return {
      state: 'denied',
      message: 'Location permission denied in browser site settings.',
      recovery: getGpsRecoveryHint('denied'),
    };
  }
  if (err.code === 2) {
    return {
      state: 'unavailable',
      message: 'Device location unavailable (enable OS Location Services / Wi-Fi positioning).',
      recovery: getGpsRecoveryHint('unavailable'),
    };
  }
  if (err.code === 3) {
    return {
      state: 'timeout',
      message: 'GPS fix timed out. Signal may be weak indoors.',
      recovery: getGpsRecoveryHint('timeout'),
    };
  }
  return {
    state: 'unavailable',
    message: err.message || 'Could not acquire GPS fix.',
    recovery: getGpsRecoveryHint('unavailable'),
  };
}

export function getDevicePosition() {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject({
        state: 'unsupported',
        message: 'Geolocation is not supported by this browser.',
        recovery: getGpsRecoveryHint('unsupported'),
      });
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ pos, mode: 'high_accuracy' }),
      (err) => {
        if (err.code === 1) {
          reject(classifyGeoError(err));
          return;
        }
        // Fallback to network/Wi-Fi positioning on desktop/laptop browsers
        navigator.geolocation.getCurrentPosition(
          (pos2) => resolve({ pos: pos2, mode: 'network_fallback' }),
          (err2) => reject(classifyGeoError(err2)),
          { enableHighAccuracy: false, maximumAge: 60000, timeout: 10000 }
        );
      },
      { enableHighAccuracy: true, maximumAge: 10000, timeout: 6000 }
    );
  });
}

export function watchDevicePosition(onPosition, onError, options = {}) {
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    onError?.({
      state: 'unsupported',
      message: 'Geolocation is not supported by this browser.',
      recovery: getGpsRecoveryHint('unsupported'),
    });
    return () => {};
  }

  const retryHighAccuracyMs = options.retryHighAccuracyMs ?? GPS_HIGH_ACCURACY_RETRY_MS;
  let activeWatchId = null;
  let retryTimer = null;
  let usingFallback = false;
  let stopped = false;

  const clearRetryTimer = () => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const scheduleHighAccuracyRetry = () => {
    clearRetryTimer();
    if (stopped || retryHighAccuracyMs <= 0) return;
    retryTimer = setTimeout(() => {
      if (stopped || !usingFallback) return;
      usingFallback = false;
      startWatch(true);
    }, retryHighAccuracyMs);
  };

  const startWatch = (highAccuracy) => {
    if (stopped) return;
    if (activeWatchId !== null) {
      navigator.geolocation.clearWatch(activeWatchId);
      activeWatchId = null;
    }
    activeWatchId = navigator.geolocation.watchPosition(
      (pos) => {
        if (stopped) return;
        const mode = highAccuracy ? 'high_accuracy' : 'network_fallback';
        onPosition(pos, mode);
        // If we are on network fallback, keep periodically trying high-accuracy GPS
        if (!highAccuracy && usingFallback) {
          scheduleHighAccuracyRetry();
        }
      },
      (err) => {
        if (stopped) return;
        if (err.code !== 1 && highAccuracy && !usingFallback) {
          usingFallback = true;
          startWatch(false);
          scheduleHighAccuracyRetry();
          return;
        }
        onError?.(classifyGeoError(err));
        if (err.code !== 1 && !highAccuracy) {
          scheduleHighAccuracyRetry();
        }
      },
      highAccuracy
        ? { enableHighAccuracy: true, maximumAge: 5000, timeout: 8000 }
        : { enableHighAccuracy: false, maximumAge: 30000, timeout: 12000 }
    );
  };

  startWatch(true);

  return () => {
    stopped = true;
    clearRetryTimer();
    if (activeWatchId !== null) {
      navigator.geolocation.clearWatch(activeWatchId);
      activeWatchId = null;
    }
  };
}

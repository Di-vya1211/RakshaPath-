import { RAINFALL_ENDPOINT } from './config.mjs';

// Daily point estimate only. Never use this to set route colours or alerts.
export async function rainPoint([lon, lat], { signal, endpoint = RAINFALL_ENDPOINT } = {}) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) ||
      Math.abs(lat) > 89 || Math.abs(lon) > 179) {
    throw new RangeError('Expected numeric [lon, lat]')
  }
  try {
    const res = await fetch(endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lat, lon }), signal, credentials: 'omit'
    })
    if (!res.ok) return null
    const data = await res.json()
    const mm = data?.daily_rain_estimate_mm
    if (data?.status !== 'available' || data.latitude !== lat || data.longitude !== lon ||
        !Number.isFinite(mm) || mm < 0 || !data.date_ist) return null
    return { mm, dateIST: data.date_ist, model: data.model }
  } catch (error) {
    if (signal?.aborted || error.name === 'AbortError') throw error
    return null
  }
}

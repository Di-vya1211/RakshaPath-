import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

// A viewport centre is never an incident location until explicitly picked.
export default function PinPicker({ center, onConfirm }) {
  const target = useRef(null);
  const mapRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [pin, setPin] = useState(null);
  const [tileError, setTileError] = useState(false);
  const [lon, lat] = Array.isArray(center) && Number.isFinite(center[0]) && Number.isFinite(center[1]) ? center : [78.9629, 20.5937];
  const hasSpecificCenter = Array.isArray(center) && Number.isFinite(center[0]) && Number.isFinite(center[1]);
  useEffect(() => {
    if (!open || !target.current) return;
    const map = L.map(target.current).setView([lat, lon], hasSpecificCenter ? 13 : 5);
    mapRef.current = map;
    setPin(null);
    setTileError(false);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
    }).on('tileerror', () => setTileError(true)).addTo(map);
    const marker = L.circleMarker([lat, lon], {color:'#c2410c',fillOpacity:0.85,radius:9});
    map.on('click', ({latlng}) => {
      marker.setLatLng(latlng).addTo(map);
      setPin({lat:latlng.lat,lon:latlng.wrap().lng});
    });
    return () => { map.remove(); mapRef.current = null; };
  }, [open, lon, lat, hasSpecificCenter]);
  return <div className="space-y-2">
    <button type="button" className="text-xs text-orange-800 font-bold underline"
      onClick={() => setOpen(!open)}>{open ? 'Cancel pin selection' : 'Drop pin on map'}</button>
    {open && <div className="space-y-2">
      <p className="text-xs">Zoom in and tap the exact location. The pin is saved only after confirmation.</p>
      <div ref={target} className="h-56 rounded-xl isolate" aria-label="Choose location" />
      {tileError && <p role="alert">Some tiles failed to load. Check the location before confirming.</p>}
      {pin && <button type="button" className="raksha-btn-primary rounded-xl p-2 text-xs"
        onClick={() => { onConfirm(pin); setOpen(false); }}>
        Confirm pin ({pin.lat.toFixed(5)}, {pin.lon.toFixed(5)})
      </button>}
    </div>}
  </div>;
}

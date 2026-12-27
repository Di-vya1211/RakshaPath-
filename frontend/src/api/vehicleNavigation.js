/**
 * Isolated Vehicle-Specific Navigation Helper for RakshaPath.
 * Defines heavy_vehicle locally without modifying embeddedEngine.js or backend YAML.
 * Keeps routing provider claims strictly honest: never claims a route is safe
 * when the provider does not enforce weight, height, width, or vehicle restrictions.
 */

export const NAV_VEHICLE_PROFILES = {
  walking: {
    id: 'walking',
    name: 'Walking / On Foot',
    base_speed_kmh: 4.8,
    safe_wading_depth_cm: 12,
    max_water_clearance_cm: 20,
    backendVehicle: 'walking',
    osrmProfiles: ['foot'],
    restrictedToStaff: false,
    restrictionNote: 'Checks footpaths when supported by the routing provider; water depth and footpath closures may be unverified.',
  },
  bike: {
    id: 'bike',
    name: 'Bike / Scooty',
    base_speed_kmh: 28,
    safe_wading_depth_cm: 10,
    max_water_clearance_cm: 15,
    backendVehicle: 'bike',
    // Try cycling/bike profile first; fall back honestly to driving if unsupported by the OSRM host
    osrmProfiles: ['bike', 'driving'],
    restrictedToStaff: false,
    restrictionNote: 'Public OSRM often serves only driving routes; bike lanes, potholes, and shallow waterlogging are not guaranteed.',
  },
  auto: {
    id: 'auto',
    name: 'Auto Rickshaw',
    base_speed_kmh: 26,
    safe_wading_depth_cm: 12,
    max_water_clearance_cm: 18,
    backendVehicle: 'auto',
    osrmProfiles: ['driving'],
    restrictedToStaff: false,
    restrictionNote: 'Uses standard car road geometry; three-wheeler restrictions and waterlogging limits are unverified.',
  },
  car: {
    id: 'car',
    name: 'Personal Car / Cab',
    base_speed_kmh: 40,
    safe_wading_depth_cm: 15,
    max_water_clearance_cm: 22,
    backendVehicle: 'car',
    osrmProfiles: ['driving'],
    restrictedToStaff: false,
    restrictionNote: 'Uses standard driving directions; real-time flooding, underpasses, and closures may be unverified.',
  },
  bus: {
    id: 'bus',
    name: 'Bus',
    base_speed_kmh: 32,
    safe_wading_depth_cm: 35,
    max_water_clearance_cm: 50,
    backendVehicle: 'bus',
    osrmProfiles: ['driving'],
    restrictedToStaff: false,
    restrictionNote: 'Public road routing does not enforce bus height, turning radius, or weight limits.',
  },
  heavy_vehicle: {
    id: 'heavy_vehicle',
    name: 'Heavy Vehicle (Truck / Tanker)',
    base_speed_kmh: 28,
    safe_wading_depth_cm: 40,
    max_water_clearance_cm: 55,
    // Map to backend's heavy transit profile (`bus`: 14t / 3.4m / 2.8m) without editing backend YAML
    backendVehicle: 'bus',
    osrmProfiles: ['driving'],
    restrictedToStaff: false,
    isHeavyVehicle: true,
    restrictionNote:
      'NOT verified for heavy vehicles. Public driving directions do NOT enforce bridge weight limits, low-clearance wires/underpasses, narrow lane widths, or no-entry timings.',
  },
  ambulance: {
    id: 'ambulance',
    name: 'Life Support Ambulance',
    base_speed_kmh: 45,
    safe_wading_depth_cm: 30,
    max_water_clearance_cm: 30,
    backendVehicle: 'ambulance',
    osrmProfiles: ['driving'],
    restrictedToStaff: true,
    restrictionNote: 'Authorized emergency role only. Confirm road closures and hospital access directly with dispatch.',
  },
  fire_tender: {
    id: 'fire_tender',
    name: 'State Fire & Rescue Tender',
    base_speed_kmh: 38,
    safe_wading_depth_cm: 50,
    max_water_clearance_cm: 50,
    backendVehicle: 'fire_tender',
    osrmProfiles: ['driving'],
    restrictedToStaff: true,
    isHeavyVehicle: true,
    restrictionNote: 'Heavy emergency unit: verify bridge load, overhead clearance, and street width before entry.',
  },
  ndrf_truck: {
    id: 'ndrf_truck',
    name: 'High-Clearance Rescue Truck',
    base_speed_kmh: 35,
    safe_wading_depth_cm: 60,
    max_water_clearance_cm: 60,
    backendVehicle: 'rescue_truck',
    osrmProfiles: ['driving'],
    restrictedToStaff: true,
    isHeavyVehicle: true,
    restrictionNote: 'High-clearance rescue unit: verify bridge capacity and local hazards before proceeding.',
  },
  flood_boat: {
    id: 'flood_boat',
    name: 'Inflatable Boat Carrier Truck',
    base_speed_kmh: 32,
    safe_wading_depth_cm: 60,
    max_water_clearance_cm: 70,
    backendVehicle: 'boat_truck',
    osrmProfiles: ['driving'],
    restrictedToStaff: true,
    isHeavyVehicle: true,
    restrictionNote: 'Requires boat launch ramp access and road clearance verification.',
  },
};

export function getVehicleNavProfile(vehicleId = 'car') {
  return NAV_VEHICLE_PROFILES[vehicleId] || NAV_VEHICLE_PROFILES.car;
}

/**
 * Computes consistent ETA for any navigation vehicle, including isolated heavy_vehicle.
 */
export function computeVehicleEtaMin(distanceKm, vehicleId = 'car', speedFactor = 0.85) {
  const dist = Number(distanceKm || 0);
  if (!Number.isFinite(dist) || dist <= 0) return 0;
  const profile = getVehicleNavProfile(vehicleId);
  const safeFactor = Math.max(0.2, Math.min(1.0, Number(speedFactor || 0.85)));
  return Math.round((dist / (profile.base_speed_kmh * safeFactor)) * 60 * 10) / 10;
}

/**
 * Honest statement of what the active routing provider actually enforces for the selected vehicle.
 */
export function getProviderVehicleCapability({
  vehicleId = 'car',
  routeData = null,
} = {}) {
  const profile = getVehicleNavProfile(vehicleId);
  const source = routeData?.source || 'unknown';
  const isBackendGraph = source === 'fastapi_backend_router' && Boolean(routeData?.is_road_verified);
  const osrmProfileUsed = routeData?.osrm_profile_used || null;
  const osrmFallback = Boolean(routeData?.osrm_profile_fallback);

  if (profile.isHeavyVehicle) {
    if (isBackendGraph) {
      return {
        level: 'partial',
        badge: 'Demo graph limits only (not road-verified)',
        isVehicleSafeVerified: false,
        warning:
          'Heavy vehicle limits (weight, height, width) are only checked against RakshaPath’s regional road graph — NOT live official highway/bridge restrictions. Do not assume this route is safe for heavy vehicles without local verification.',
        providerProfile: `${profile.backendVehicle} (regional graph)`,
      };
    }
    return {
      level: 'unverified',
      badge: 'Heavy vehicle restrictions NOT enforced',
      isVehicleSafeVerified: false,
      warning:
        'Not safe-verified for heavy vehicles: the current routing provider uses standard car directions and does NOT enforce weight, height, width, bridge load, or truck no-entry restrictions.',
      providerProfile: osrmProfileUsed ? `OSRM ${osrmProfileUsed}` : 'standard driving',
    };
  }

  if (vehicleId === 'bike' && osrmFallback) {
    return {
      level: 'unverified',
      badge: 'Bike profile unavailable — using driving route',
      isVehicleSafeVerified: false,
      warning:
        'The routing server did not return a bike-specific route, so driving road directions are shown instead. Check for one-ways, flyovers, potholes, and waterlogging manually.',
      providerProfile: `OSRM ${osrmProfileUsed || 'driving'} (fallback)`,
    };
  }

  if (vehicleId === 'walking') {
    if (source === 'osrm' && osrmProfileUsed === 'foot') {
      return {
        level: 'partial',
        badge: 'OSRM foot profile (hazards unverified)',
        isVehicleSafeVerified: false,
        warning:
          'Walking path uses OpenStreetMap foot routing. Water depth, open drains, and street closures are NOT verified.',
        providerProfile: 'OSRM foot',
      };
    }
    return {
      level: 'unverified',
      badge: 'Walking safety unverified',
      isVehicleSafeVerified: false,
      warning:
        'Footpath condition, water depth, and closures are not verified by live data.',
      providerProfile: osrmProfileUsed ? `OSRM ${osrmProfileUsed}` : isBackendGraph ? 'walking (regional graph)' : 'unavailable',
    };
  }

  if (isBackendGraph) {
    return {
      level: 'partial',
      badge: `${profile.name} (regional graph)`,
      isVehicleSafeVerified: false,
      warning:
        'Evaluated on RakshaPath’s regional road graph with estimated hazard profiles. Live road closures and exact vehicle limits remain unverified.',
      providerProfile: `${profile.backendVehicle} (regional graph)`,
    };
  }

  return {
    level: 'unverified',
    badge: source === 'osrm' ? `OSRM ${osrmProfileUsed || 'driving'} (hazards unverified)` : 'Vehicle limits unverified',
    isVehicleSafeVerified: false,
    warning: profile.restrictionNote,
    providerProfile: osrmProfileUsed ? `OSRM ${osrmProfileUsed}` : source,
  };
}

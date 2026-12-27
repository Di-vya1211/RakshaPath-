import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getVehicleNavProfile,
  computeVehicleEtaMin,
  getProviderVehicleCapability,
} from '../src/api/vehicleNavigation.js';

test('heavy_vehicle is isolated, public, and never claims safe verification', () => {
  const hv = getVehicleNavProfile('heavy_vehicle');
  assert.equal(hv.id, 'heavy_vehicle');
  assert.equal(hv.restrictedToStaff, false);
  assert.equal(hv.isHeavyVehicle, true);
  assert.equal(hv.backendVehicle, 'bus');

  const osrmCap = getProviderVehicleCapability({
    vehicleId: 'heavy_vehicle',
    routeData: { source: 'osrm', osrm_profile_used: 'driving', is_road_verified: false },
  });
  assert.equal(osrmCap.level, 'unverified');
  assert.equal(osrmCap.isVehicleSafeVerified, false);
  assert.match(osrmCap.warning, /NOT enforce/i);

  const backendCap = getProviderVehicleCapability({
    vehicleId: 'heavy_vehicle',
    routeData: { source: 'fastapi_backend_router', is_road_verified: true },
  });
  assert.equal(backendCap.level, 'partial');
  assert.equal(backendCap.isVehicleSafeVerified, false);
});

test('ambulance stays restricted to staff roles', () => {
  assert.equal(getVehicleNavProfile('ambulance').restrictedToStaff, true);
  assert.equal(getVehicleNavProfile('walking').restrictedToStaff, false);
  assert.equal(getVehicleNavProfile('bike').restrictedToStaff, false);
  assert.equal(getVehicleNavProfile('car').restrictedToStaff, false);
});

test('bike profile discloses fallback when OSRM serves driving directions', () => {
  const cap = getProviderVehicleCapability({
    vehicleId: 'bike',
    routeData: {
      source: 'osrm',
      osrm_profile_used: 'driving',
      osrm_profile_fallback: true,
      is_road_verified: false,
    },
  });
  assert.equal(cap.level, 'unverified');
  assert.match(cap.badge, /fallback|unavailable/i);
  assert.equal(cap.isVehicleSafeVerified, false);
});

test('computeVehicleEtaMin differentiates walking, car, and heavy_vehicle', () => {
  const walkEta = computeVehicleEtaMin(5, 'walking', 1.0);
  const carEta = computeVehicleEtaMin(5, 'car', 1.0);
  const hvEta = computeVehicleEtaMin(5, 'heavy_vehicle', 1.0);
  assert.ok(walkEta > hvEta);
  assert.ok(hvEta > carEta);
});

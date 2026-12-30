import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isOfficialLoginEnabled,
  parseWaterDepthCm,
  formatWaterDepthDisplay,
  extractBackendReportId,
  buildFieldReportFormData,
} from '../src/api/reportPayload.mjs';

test('isOfficialLoginEnabled enforces HTTPS in prod and allows localhost/127.0.0.1 only in dev', () => {
  assert.equal(isOfficialLoginEnabled({ VITE_VERIFIED_LOGIN: 'false', VITE_API_BASE_URL: 'https://api.example.org', DEV: true }), false);
  assert.equal(isOfficialLoginEnabled({ VITE_VERIFIED_LOGIN: 'true', VITE_API_BASE_URL: 'https://api.example.org', DEV: false }), true);
  assert.equal(isOfficialLoginEnabled({ VITE_VERIFIED_LOGIN: 'true', VITE_API_BASE_URL: 'http://localhost:8000', DEV: false }), false);
  assert.equal(isOfficialLoginEnabled({ VITE_VERIFIED_LOGIN: 'true', VITE_API_BASE_URL: 'http://127.0.0.1:8000', DEV: false }), false);
  assert.equal(isOfficialLoginEnabled({ VITE_VERIFIED_LOGIN: 'true', VITE_API_BASE_URL: 'http://localhost:8000', DEV: true }), true);
  assert.equal(isOfficialLoginEnabled({ VITE_VERIFIED_LOGIN: 'true', VITE_API_BASE_URL: 'http://127.0.0.1:8000', DEV: true }), true);
  // Reject deceptive hostnames starting with localhost
  assert.equal(isOfficialLoginEnabled({ VITE_VERIFIED_LOGIN: 'true', VITE_API_BASE_URL: 'http://localhost.evil.com', DEV: true }), false);
  assert.equal(isOfficialLoginEnabled({ VITE_VERIFIED_LOGIN: 'true', VITE_API_BASE_URL: 'http://example.com', DEV: true }), false);
});

test('parseWaterDepthCm and formatWaterDepthDisplay keep unknown as null/Unknown and preserve 0', () => {
  assert.equal(parseWaterDepthCm(''), null);
  assert.equal(parseWaterDepthCm('   '), null);
  assert.equal(parseWaterDepthCm('unknown'), null);
  assert.equal(parseWaterDepthCm(null), null);
  assert.equal(parseWaterDepthCm(0), 0);
  assert.equal(parseWaterDepthCm('0'), 0);
  assert.equal(parseWaterDepthCm('45'), 45);
  assert.ok(Number.isNaN(parseWaterDepthCm('350')));
  assert.ok(Number.isNaN(parseWaterDepthCm('-5')));

  assert.equal(formatWaterDepthDisplay(null, 'en'), 'Unknown');
  assert.equal(formatWaterDepthDisplay(undefined, 'hi'), 'अज्ञात');
  assert.equal(formatWaterDepthDisplay('', 'en'), 'Unknown');
  assert.equal(formatWaterDepthDisplay(0, 'en'), '0 cm');
  assert.equal(formatWaterDepthDisplay(30, 'hi'), '30 cm');
});

test('buildFieldReportFormData omits unknown water_depth_cm, preserves 0, and attaches logged-in identity', () => {
  const { form: fUnknown } = buildFieldReportFormData(
    { lat: 30.65, lon: 79.02, water_depth_cm: null, region_id: '' },
    { sessionUser: { user_id: 'usr-1', display_name: 'Asha', role: 'citizen' } }
  );
  assert.equal(fUnknown.has('water_depth_cm'), false);
  assert.equal(fUnknown.has('region_id'), false);
  assert.equal(fUnknown.get('reporter_callsign'), 'Asha');

  const { form: fZero } = buildFieldReportFormData(
    { lat: 30.65, lon: 79.02, water_depth_cm: 0 },
    { sessionUser: { user_id: 'usr-2', callsign: 'CIT-9' } }
  );
  assert.equal(fZero.get('water_depth_cm'), '0');
  assert.equal(fZero.get('reporter_callsign'), 'CIT-9');

  assert.throws(() => buildFieldReportFormData({ lat: null, lon: 79.02 }), /location/i);
});

test('buildFieldReportFormData preserves explicit client_report_id across retries', () => {
  const { form, clientReportId } = buildFieldReportFormData(
    { client_report_id: 'REP-RETRY-123', lat: 30.65, lon: 79.02 },
    {}
  );
  assert.equal(clientReportId, 'REP-RETRY-123');
  assert.equal(form.get('client_report_id'), 'REP-RETRY-123');
});

test('extractBackendReportId rejects missing IDs', () => {
  assert.equal(extractBackendReportId({ success: true, report: { id: 'FREP-99' } }), 'FREP-99');
  assert.equal(extractBackendReportId({ success: true, report: {} }), null);
  assert.equal(extractBackendReportId({ success: true }), null);
  assert.equal(extractBackendReportId(null), null);
});

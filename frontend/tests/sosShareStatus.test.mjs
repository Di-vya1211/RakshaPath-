import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifySosResult,
  buildSosSmsPayload,
  buildSmsHref,
  parseShareExpiryMs,
  isShareExpiredAt,
  formatRemainingTime,
  classifyShareError,
  buildFamilyShareUrl,
} from '../src/api/sosShareStatus.mjs';

test('classifySosResult marks demo mode and demo payloads as non-dispatched', () => {
  const demoFlag = classifySosResult({ demo: true }, { isDemoMode: false });
  assert.equal(demoFlag.kind, 'demo_only');
  assert.equal(demoFlag.isRealDispatch, false);
  assert.equal(demoFlag.emergencyServiceNotified, false);

  const demoMode = classifySosResult(
    {
      success: true,
      sos_id: 'SOS-1234',
      delivery_status: 'acknowledged',
      official_cad_bridge: { '112_erss': 'live_authorized' },
    },
    { isDemoMode: true }
  );
  assert.equal(demoMode.kind, 'demo_only');
  assert.equal(demoMode.emergencyServiceNotified, false);
});

test('classifySosResult treats backend demo CAD response as saved_demo_cad, never real dispatch', () => {
  const res = classifySosResult(
    {
      success: true,
      sos_id: 'SOS-ABCD1234',
      message: 'Civilian SOS registered. Emergency dispatch alerted.',
      delivery_status: 'dispatched_to_rakshapath_command_demo_cad',
      official_cad_bridge: {
        '112_erss': 'demonstration_adapter_call_112_directly',
        '108_ambulance': 'demonstration_adapter_call_108_directly',
      },
      share_token: 'SHR-999',
    },
    { isDemoMode: false }
  );
  assert.equal(res.kind, 'saved_demo_cad');
  assert.equal(res.isRealDispatch, false);
  assert.equal(res.emergencyServiceNotified, false);
  assert.equal(res.showDemoNotice, true);
  assert.equal(res.shareToken, 'SHR-999');
});

test('classifySosResult handles offline fallback and failed responses honestly', () => {
  const offline = classifySosResult(
    { success: false, status: 'OFFLINE_FALLBACK', delivery_status: 'unconfirmed' },
    { isDemoMode: false }
  );
  assert.equal(offline.kind, 'offline_unconfirmed');
  assert.equal(offline.isRealDispatch, false);

  const failed = classifySosResult({ success: false, sos_id: 'SOS-1' }, { isDemoMode: false });
  assert.equal(failed.kind, 'failed');
  assert.equal(failed.emergencyServiceNotified, false);

  const empty = classifySosResult(null, { isDemoMode: false });
  assert.equal(empty.kind, 'offline_unconfirmed');
});

test('classifySosResult distinguishes pending vs acknowledged on live authorized CAD', () => {
  const pending = classifySosResult(
    {
      success: true,
      sos_id: 'SOS-LIVE1',
      delivery_status: 'dispatched_to_rakshapath_command_and_official_cad',
      official_cad_bridge: { '112_erss': 'live_authorized', '108_ambulance': 'live_authorized' },
    },
    { isDemoMode: false }
  );
  assert.equal(pending.kind, 'saved_pending_ack');
  assert.equal(pending.isRealDispatch, false);
  assert.equal(pending.emergencyServiceNotified, false);

  const ack = classifySosResult(
    {
      success: true,
      sos_id: 'SOS-LIVE2',
      delivery_status: 'acknowledged',
      official_cad_bridge: { '112_erss': 'live_authorized', '108_ambulance': 'demonstration_adapter_call_108_directly' },
    },
    { isDemoMode: false }
  );
  assert.equal(ack.kind, 'cad_acknowledged');
  assert.equal(ack.isRealDispatch, true);
  assert.equal(ack.emergencyServiceNotified, true);
});

test('buildSosSmsPayload and buildSmsHref handle valid and missing coordinates', () => {
  const en = buildSosSmsPayload({
    lat: 30.651234,
    lon: 79.021234,
    hazardType: 'trapped_in_flood',
    landmark: 'Near Sonprayag Bridge',
    sosId: 'SOS-77',
    lang: 'en',
  });
  assert.match(en, /SOS HELP NEEDED/);
  assert.match(en, /Lat:30\.65123 Lon:79\.02123/);
  assert.match(en, /Near Sonprayag Bridge/);
  assert.match(en, /ID:SOS-77/);
  assert.ok(buildSmsHref(en).startsWith('sms:?body='));

  const hiNoCoords = buildSosSmsPayload({ lat: null, lon: null, hazardType: 'medical_emergency', lang: 'hi' });
  assert.match(hiNoCoords, /SOS मदद चाहिए/);
  assert.doesNotMatch(hiNoCoords, /Lat:/);
});

test('share expiry parsing, checking, and EN/HI formatting', () => {
  const now = Date.parse('2026-12-28T10:00:00Z');
  assert.equal(parseShareExpiryMs(''), null);
  assert.equal(parseShareExpiryMs(null), null);
  assert.equal(isShareExpiredAt('invalid', now), null);
  assert.equal(isShareExpiredAt('2026-12-28T09:59:59Z', now), true);
  assert.equal(isShareExpiredAt('2026-12-28T10:00:00Z', now), true);
  assert.equal(isShareExpiredAt('2026-12-28T10:45:00Z', now), false);

  assert.equal(formatRemainingTime('2026-12-28T09:50:00Z', now, 'en'), 'Expired');
  assert.equal(formatRemainingTime('2026-12-28T09:50:00Z', now, 'hi'), 'समाप्त');
  assert.equal(formatRemainingTime('2026-12-28T10:00:30Z', now, 'en'), '<1m left');
  assert.equal(formatRemainingTime('2026-12-28T10:45:00Z', now, 'en'), '45m left');
  assert.equal(formatRemainingTime('2026-12-28T11:20:00Z', now, 'hi'), '1 घंटे 20 मिनट शेष');
  assert.equal(formatRemainingTime('2026-12-28T12:00:00Z', now, 'en'), '2h left');
});

test('classifyShareError distinguishes offline, timeout, and server_error', () => {
  assert.equal(classifyShareError({ name: 'TimeoutError' }, { isOnline: true }), 'timeout');
  assert.equal(classifyShareError({ name: 'AbortError' }, { isOnline: true }), 'timeout');
  assert.equal(classifyShareError(new Error('HTTP 500'), { isOnline: false }), 'offline');
  assert.equal(classifyShareError(new TypeError('Failed to fetch'), { isOnline: true }), 'offline');
  assert.equal(classifyShareError(new Error('Internal Server Error'), { isOnline: true }), 'server_error');
});

test('buildFamilyShareUrl encodes share id cleanly', () => {
  assert.equal(
    buildFamilyShareUrl('https://example.com/', 'abc 123'),
    'https://example.com/#/share/abc%20123'
  );
  assert.equal(buildFamilyShareUrl('https://example.com', ''), '');
});

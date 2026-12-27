import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VOICE_ALERT_TEMPLATES,
  buildTurnInstruction,
  checkVoiceAvailability,
  speakVoiceAlert,
  speakVoiceEvent,
  repeatLastVoiceAlert,
  _resetVoiceAlertStateForTests,
} from '../src/api/voiceAlerts.js';

function withMockSpeech(voices, fn) {
  const origWindow = globalThis.window;
  const origUtter = globalThis.SpeechSynthesisUtterance;
  const spoken = [];
  globalThis.SpeechSynthesisUtterance = class {
    constructor(text) {
      this.text = text;
      this.lang = '';
      this.voice = null;
      this.rate = 1;
    }
  };
  globalThis.window = {
    speechSynthesis: {
      getVoices: () => voices,
      cancel: () => {},
      speak: (u) => spoken.push(u),
    },
  };
  try {
    return fn(spoken);
  } finally {
    globalThis.window = origWindow;
    globalThis.SpeechSynthesisUtterance = origUtter;
  }
}

test('Hindi templates use Devanagari and cover turns, reroutes, and closures', () => {
  for (const key of ['road_closure_ahead', 'demo_closure_ahead', 'off_route', 'rerouting', 'switched_to_alternative', 'all_routes_closed', 'gps_signal_lost']) {
    assert.ok(/[\u0900-\u097F]/.test(VOICE_ALERT_TEMPLATES[key].hi), `${key} should be Devanagari Hindi`);
    assert.ok(VOICE_ALERT_TEMPLATES[key].en.length > 5);
  }
});

test('buildTurnInstruction creates localized turn prompts with distance', () => {
  const seg = { maneuver_type: 'turn', maneuver_modifier: 'left', street_name: 'MG Road' };
  const en = buildTurnInstruction(seg, 'en', 240);
  const hi = buildTurnInstruction(seg, 'hi', 240);
  assert.match(en, /250 meters.*turn left.*MG Road/i);
  assert.match(hi, /250 मीटर.*MG Road.*बाएँ मुड़ें/);

  const arr = buildTurnInstruction({ maneuver_type: 'arrive' }, 'hi', 20);
  assert.match(arr, /गंतव्य/);
});

test('missing Hindi voice falls back to text and notifies the user', () => {
  _resetVoiceAlertStateForTests();
  withMockSpeech([{ lang: 'en-US', name: 'English US' }], (spoken) => {
    const avail = checkVoiceAvailability('hi');
    assert.equal(avail.available, false);
    assert.match(avail.reason, /No Hindi/i);

    const res = speakVoiceEvent('road_closure_ahead', 'hi', false);
    assert.equal(res.spoken, false);
    assert.equal(res.textFallback, true);
    assert.match(res.reason, /No Hindi/i);
    assert.match(res.text, /[\u0900-\u097F]/);
    assert.equal(spoken.length, 0);
  });
});

test('available Hindi voice speaks, deduplicates, and repeats', () => {
  _resetVoiceAlertStateForTests();
  withMockSpeech([{ lang: 'hi-IN', name: 'Google Hindi' }], (spoken) => {
    const first = speakVoiceEvent('rerouting', 'hi', false);
    assert.equal(first.spoken, true);
    assert.equal(spoken.length, 1);
    assert.equal(spoken[0].lang, 'hi-IN');

    const dupe = speakVoiceEvent('rerouting', 'hi', false);
    assert.equal(dupe.spoken, false);
    assert.equal(spoken.length, 1);

    const rep = repeatLastVoiceAlert(false);
    assert.equal(rep.spoken, true);
    assert.equal(spoken.length, 2);

    const muted = speakVoiceAlert('Test', 'en', true, { force: true });
    assert.equal(muted.spoken, false);
    assert.equal(muted.textFallback, true);
  });
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isValidRainPoint,
  normalizeRainPoint,
  rainCoordKey,
  formatRainEstimate,
} from '../src/api/rainDisplay.mjs';
import { rainPoint } from '../src/api/rainPoint.mjs';

test('formatRainEstimate preserves 0 mm and formats decimals cleanly', () => {
  assert.equal(formatRainEstimate(0), '0 mm');
  assert.equal(formatRainEstimate(0.154), '0.15 mm');
  assert.equal(formatRainEstimate(0.004), '0.004 mm');
  assert.equal(formatRainEstimate(12.5), '12.5 mm');
  assert.equal(formatRainEstimate(null), null);
  assert.equal(formatRainEstimate(undefined), null);
  assert.equal(formatRainEstimate(NaN), null);
  assert.equal(formatRainEstimate(-1), null);
  assert.equal(formatRainEstimate(''), null);
  assert.equal(formatRainEstimate(false), null);
});

test('coordinate validation and stable key generation', () => {
  assert.equal(isValidRainPoint([78.0081, 27.1767]), true);
  assert.equal(isValidRainPoint([null, 27.1767]), false);
  assert.equal(isValidRainPoint(['', 27.1767]), false);
  assert.equal(isValidRainPoint([false, 27.1767]), false);
  assert.equal(isValidRainPoint([180, 27]), false);
  assert.equal(isValidRainPoint([78, 90]), false);
  assert.deepEqual(normalizeRainPoint(['78.0081', '27.1767']), [78.0081, 27.1767]);
  assert.equal(normalizeRainPoint(null), null);
  assert.equal(rainCoordKey([78.0081, 27.1767]), rainCoordKey([78.008101, 27.176701]));
  assert.notEqual(rainCoordKey([78.0081, 27.1767]), rainCoordKey([80.9462, 26.8467]));
});

test('rainPoint rethrows AbortError when a stale request is aborted', async (t) => {
  const controller = new AbortController();
  t.mock.method(globalThis, 'fetch', (_url, opts) => {
    return new Promise((_resolve, reject) => {
      opts.signal.addEventListener('abort', () => {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        reject(err);
      });
    });
  });

  const promise = rainPoint([78.0081, 27.1767], { signal: controller.signal });
  controller.abort();
  await assert.rejects(promise, (err) => err.name === 'AbortError');
});

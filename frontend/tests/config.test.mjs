import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_LOCAL_BACKEND_URL,
  DEFAULT_PROD_BACKEND_URL,
  resolveApiConfig,
} from '../src/api/config.mjs';

test('dev default keeps localhost backend and relative Vite proxy paths for ML services', () => {
  const cfg = resolveApiConfig({ PROD: false });
  assert.equal(cfg.apiBaseUrl, DEFAULT_LOCAL_BACKEND_URL);
  assert.equal(cfg.rainfallBaseUrl, '');
  assert.equal(cfg.corridorBaseUrl, '');
  assert.equal(cfg.rainfallEndpoint, '/api/ml/rainfall');
  assert.equal(cfg.corridorBasePath, '/api/ml/corridor');
});

test('production build preserves Render default backend so Vercel does not break', () => {
  const cfg = resolveApiConfig({ PROD: true });
  assert.equal(cfg.apiBaseUrl, DEFAULT_PROD_BACKEND_URL);
  assert.equal(cfg.apiBaseUrl, 'https://rakshapath-backend-l6ka.onrender.com');
  assert.equal(cfg.rainfallEndpoint, '/api/ml/rainfall');
  assert.equal(cfg.corridorBasePath, '/api/ml/corridor');
});

test('explicit env variables override backend, rainfall ML, and NH107 corridor independently', () => {
  const cfg = resolveApiConfig({
    PROD: true,
    VITE_API_BASE_URL: 'https://api.example.org/',
    VITE_RAINFALL_API_BASE_URL: 'http://127.0.0.1:8014/',
    VITE_CORRIDOR_API_BASE_URL: 'http://127.0.0.1:8030///',
  });
  assert.equal(cfg.apiBaseUrl, 'https://api.example.org');
  assert.equal(cfg.rainfallBaseUrl, 'http://127.0.0.1:8014');
  assert.equal(cfg.corridorBaseUrl, 'http://127.0.0.1:8030');
  assert.equal(cfg.rainfallEndpoint, 'http://127.0.0.1:8014/api/ml/rainfall');
  assert.equal(cfg.corridorBasePath, 'http://127.0.0.1:8030/api/ml/corridor');
});

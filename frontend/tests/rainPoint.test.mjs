import test from 'node:test'
import assert from 'node:assert/strict'
import { rainPoint } from '../src/api/rainPoint.mjs'
const point = [78.0081, 27.1767]
const sample = {status:'available', latitude:27.1767, longitude:78.0081,
  date_ist:'2026-12-27', daily_rain_estimate_mm:0.154, model:'rain_research_v1'}
test('point order and response',async t=>{
  t.mock.method(globalThis,'fetch',async()=>Response.json(sample))
  assert.equal((await rainPoint(point)).mm,0.154)
  const [url, opts] = fetch.mock.calls[0].arguments
  assert.equal(url,'/api/ml/rainfall')
  assert.deepEqual(JSON.parse(opts.body),{lat:27.1767,lon:78.0081})
})
test('preserves zero',async t=>{
  t.mock.method(globalThis,'fetch',async()=>Response.json({...sample,daily_rain_estimate_mm:0}))
  assert.equal((await rainPoint(point)).mm,0)
})
test('missing model',async t=>{
  t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:503}))
  assert.equal(await rainPoint(point),null)
})
test('unrelated location',async t=>{
  t.mock.method(globalThis,'fetch',async()=>Response.json({...sample,latitude:19}))
  assert.equal(await rainPoint(point),null)
})
test('invalid point',async()=>assert.rejects(rainPoint([null,27]), RangeError))

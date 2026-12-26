import { matchRole, assignedRole, businessRoles, workspace } from '../server/workspaces.mjs';
import { get, put, del, BlobPreconditionFailedError } from '@vercel/blob';
import { randomBytes, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const hash = text => createHash('sha256').update(text).digest('hex');
const random = () => randomBytes(32).toString('hex');
const cookie = '__Host-rp_session';
const ttl = 8 * 3600;
const store = { access: 'private', useCache: false };
const writes = { access: 'private', addRandomSuffix: false, allowOverwrite: false, contentType: 'application/json' };
const buckets = new Map();
function limited(ip) {
  const now = Date.now();
  if (buckets.size > 4096) buckets.clear();
  const item = buckets.get(ip);
  if (!item || now >= item.until) {
    buckets.set(ip, { count: 1, until: now + 60000 });
    return false;
  }
  return ++item.count > 15;
}
async function read(key) {
  const data = await get(key, store);
  if (!data) return null;
  return { value: await new Response(data.stream).json(), etag: data.blob.etag };
}
const db = {
  read,
  save: (key, value, etag) => put(key, JSON.stringify(value),
    etag ? { ...writes, allowOverwrite:true, ifMatch:etag } : writes),
  remove: (key, etag) => del(key,{ifMatch:etag}),
};
const passwordKey = (password, salt) => derive(password, salt, 64, {
  N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024
});

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const reply = (status, data = {}) => res.status(status).json(data);
  const setCookie = token => res.setHeader('Set-Cookie', cookie+'='+token+'; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age='+(token ? ttl : 0));
  if (req.method !== 'POST' || !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return reply(405);
  if (req.headers.origin && req.headers.origin !== 'https://' + req.headers.host) return reply(403);
  if (+req.headers['content-length'] > 4096) return reply(413);
  const body = req.body || {};
  const { action, password, role } = body;
  const token = req.cookies?.[cookie] || '';
  const [key, proof] = /^[a-f0-9]{64}\.[a-f0-9]{64}$/.test(token) ? token.split('.') : [];
  const file = id => 'rp-accounts/v1/' + id + '.json';
  const profile = rec => ({ user: { user_id: rec.id, display_name: rec.name, role: 'citizen', roles: ['citizen'] }, expires: rec.expires });
  try {
    if (action === 'session' || action === 'logout' || action === 'workspace') {
      if (action === 'logout') setCookie('');
      const found = key && await read(file(key));
      if (!found || found.value.session !== hash(proof) || found.value.expires <= Date.now()) {
        if (action === 'workspace') return reply(401);
        setCookie('');
        return reply(200, { user: null });
      }
      if (action === 'workspace') {
        return reply(200, await workspace(found.value, body, db));
      }
      if (action === 'session') return reply(200, profile(found.value));
      await put(file(key), JSON.stringify({ ...found.value, session: null, expires: 0 }),
        { ...writes, allowOverwrite: true, ifMatch: found.etag });
      return reply(200, { user: null });
    }
    if (!['login', 'register', 'delete'].includes(action) || (role !== 'citizen' && !(action === 'login' && businessRoles.includes(role)))) return reply(403);
    if (limited(req.headers['x-real-ip'] || req.socket.remoteAddress)) return reply(429);
    const id = typeof body.user_id === 'string' ? body.user_id.trim().toLowerCase() : '';
    if (!/^[a-z0-9][a-z0-9_.+@-]{2,119}$/.test(id) || typeof password !== 'string' ||
        password.length < 12 || password.length > 128) return reply(422);
    if(id==='demo.raksha'||password==='Practice@2026')return reply(403);
    const path = file(hash(id));
    const found = await read(path);
    let record;
    if (action === 'register') {
      const name = typeof body.display_name === 'string' && body.display_name.trim();
      if (!name || name.length > 80) return reply(422);
      if (found) return reply(409);
      const salt = random();
      record = { id: random(), name, salt, digest: (await passwordKey(password, salt)).toString('hex') };
    } else {
      const check = await passwordKey(password, found?.value.salt || random());
      if (!found || !timingSafeEqual(check, Buffer.from(found.value.digest, 'hex'))) return reply(401);
      record = found.value;
      if (role !== 'citizen' && !(await matchRole(record,db,role,body.staffId))) return reply(403);
      if (action === 'delete') {
        if (key !== hash(id) || record.session !== hash(proof) || record.expires <= Date.now()) return reply(403);
        if (await assignedRole(record,db)) return reply(409);
        await del(path, { ifMatch: found.etag });
        setCookie('');
        return reply(200, { user: null });
      }
    }
    record.loginRole=role;
    record.staffId=role==='citizen'?'':String(body.staffId||'').trim().toUpperCase();
    const next = random();
    record.session = hash(next);
    record.expires = Date.now() + ttl * 1000;
    await put(path, JSON.stringify(record), found ? { ...writes, allowOverwrite: true, ifMatch: found.etag } : writes);
    setCookie(hash(id)+'.'+next);
    return reply(200, profile(record));
  } catch (err) {
    if (err.workspaceStatus) return reply(err.workspaceStatus);
    if (err instanceof BlobPreconditionFailedError || /already exists/i.test(err.message)) return reply(409);
    console.error('Account storage error', err.name);
    return reply(503);
  }
}

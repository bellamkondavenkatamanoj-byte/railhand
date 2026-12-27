import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import dns from 'node:dns';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { readFile } from 'node:fs/promises';
import { randomBytes, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import Anthropic from '@anthropic-ai/sdk';
import { think, draft } from './public/brain.js';
import { run, validate, aiRequest, planRequest, planResult, TYPES } from './public/engine.js';

const env = process.env, PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const MODEL = env.CLAUDE_MODEL || 'claude-opus-5-6', AI_DAILY = Number(env.AI_DAILY_LIMIT || 200);
const hasAI = !!(env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_PROFILE);
const claude = hasAI ? new Anthropic() : null;
// Sign-up needs INVITE_CODE when it is set. A public (HTTPS) server without one takes no new accounts.
const INVITE = env.INVITE_CODE || '', signup = INVITE ? 'invite' : env.SECURE_COOKIES === '1' ? 'closed' : 'open';
// Who does the AI steps: Claude if it has a key, else any free OpenAI-style API, else the built-in model.
const FREE = env.FREE_AI_URL && env.FREE_AI_MODEL ? { url: env.FREE_AI_URL.replace(/\/$/, ''), model: env.FREE_AI_MODEL, key: env.FREE_AI_KEY } : null;
const engine = hasAI ? 'claude' : FREE ? 'free-api' : 'built-in';
const kdf = promisify(scrypt), token = () => randomBytes(24).toString('base64url'), sha = s => createHash('sha256').update(s).digest('hex');

const db = new DatabaseSync(env.DATABASE || 'railhand.db');
db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL, ai_day TEXT, ai_used INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, user INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS workflows(id TEXT PRIMARY KEY, user INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, doc TEXT NOT NULL, live INTEGER DEFAULT 0, hook TEXT UNIQUE NOT NULL, next INTEGER, updated INTEGER);
CREATE TABLE IF NOT EXISTS runs(id INTEGER PRIMARY KEY, user INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, workflow TEXT, name TEXT, source TEXT, status TEXT, at INTEGER, ms INTEGER, detail TEXT);
CREATE TABLE IF NOT EXISTS records(id INTEGER PRIMARY KEY, user INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, tbl TEXT, at INTEGER, row TEXT);
CREATE INDEX IF NOT EXISTS runs_user ON runs(user,id); CREATE INDEX IF NOT EXISTS records_user ON records(user,id);`);
const q = Object.fromEntries(Object.entries({
  addUser: 'INSERT INTO users(email,salt,hash) VALUES(?,?,?)', userBy: 'SELECT * FROM users WHERE email=?', user: 'SELECT * FROM users WHERE id=?',
  addSession: 'INSERT INTO sessions VALUES(?,?,?)', session: 'SELECT u.* FROM sessions s JOIN users u ON u.id=s.user WHERE s.id=? AND s.expires>?', endSession: 'DELETE FROM sessions WHERE id=?', sweep: 'DELETE FROM sessions WHERE expires<?',
  flows: 'SELECT * FROM workflows WHERE user=? ORDER BY updated DESC', flow: 'SELECT * FROM workflows WHERE id=? AND user=?', hook: 'SELECT * FROM workflows WHERE hook=? AND live=1',
  put: 'INSERT INTO workflows(id,user,doc,live,hook,next,updated) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET doc=excluded.doc,live=excluded.live,next=excluded.next,updated=excluded.updated WHERE user=excluded.user',
  del: 'DELETE FROM workflows WHERE id=? AND user=?', due: 'SELECT * FROM workflows WHERE live=1 AND next<=?', bump: 'UPDATE workflows SET next=? WHERE id=?',
  addRun: 'INSERT INTO runs(user,workflow,name,source,status,at,ms,detail) VALUES(?,?,?,?,?,?,?,?)', runs: 'SELECT * FROM runs WHERE user=? ORDER BY id DESC LIMIT 50',
  trimRuns: 'DELETE FROM runs WHERE user=?1 AND id<=(SELECT id FROM runs WHERE user=?1 ORDER BY id DESC LIMIT 1 OFFSET 1000)',
  addRow: 'INSERT INTO records(user,tbl,at,row) VALUES(?,?,?,?)', rows: 'SELECT * FROM records WHERE user=? ORDER BY id DESC LIMIT 200',
  ai: 'UPDATE users SET ai_day=?, ai_used=? WHERE id=?',
}).map(([k, s]) => [k, db.prepare(s)]));

const fail = (status, message) => Object.assign(new Error(message), { status });

/* ---------- Outside world ---------- */

// Workflows may call any public address but never this machine or its private network.
const blocked = new net.BlockList();
for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) blocked.addSubnet(a, n, 'ipv4');
export function isPublic(ip) {
  if (net.isIPv4(ip)) return !blocked.check(ip, 'ipv4');
  // IPv6: only global unicast, minus the ranges that wrap or tunnel IPv4 (Teredo, 6to4).
  const canon = new URL(`http://[${ip.split('%')[0]}]`).hostname.slice(1, -1);
  return /^[23][0-9a-f]{3}:/.test(canon) && !/^2002:/.test(canon) && !/^2001:(0{0,4}:|:)/.test(canon);
}
// The check happens at connect time, so a name cannot resolve to one address here and another later.
const guarded = (host, opts, cb) => dns.lookup(host, { ...opts, all: true }, (err, found) => {
  if (err) return cb(err);
  if (!found.length || !found.every(a => isPublic(a.address))) return cb(new Error('That address is on a private network'));
  opts.all ? cb(null, found) : cb(null, found[0].address, found[0].family);
});
export function outbound({ method, url, headers = {}, body }) {
  return new Promise((ok, no) => {
    let u; try { u = new URL(url); } catch { return no(new Error('The address is not valid')); }
    if (!/^https?:$/.test(u.protocol)) return no(new Error('Only http and https addresses work'));
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) && !isPublic(host)) return no(new Error('That address is on a private network'));
    if (body && !Object.keys(headers).some(k => k.toLowerCase() === 'content-type')) headers = { ...headers, 'Content-Type': 'application/json' };
    const req = (u.protocol === 'https:' ? https : http).request(u, { method, headers, lookup: guarded, signal: AbortSignal.timeout(20000) }, res => {
      const parts = []; let size = 0;
      res.on('data', c => { size += c.length; size > 1e6 ? req.destroy(new Error('The answer was larger than 1 MB')) : parts.push(c); });
      res.on('error', no);
      res.on('end', () => {
        let out = Buffer.concat(parts).toString('utf8'); try { out = JSON.parse(out); } catch { /* keep text */ }
        ok({ status: res.statusCode, body: out });
      });
    });
    req.on('error', e => no(e.name === 'TimeoutError' || e.name === 'AbortError' ? new Error('No answer within 20 seconds') : e));
    req.end(body || undefined);
  });
}

/** Groq, Google AI Studio, OpenRouter, Ollama and others all speak this format. */
export async function askFree(prompt, schema, api = FREE) {
  let r; try {
    r = await fetch(api.url + '/chat/completions', { method: 'POST', signal: AbortSignal.timeout(90000), headers: { 'Content-Type': 'application/json', ...(api.key && { Authorization: `Bearer ${api.key}` }) },
      body: JSON.stringify({ model: api.model, response_format: { type: 'json_object' }, messages: [{ role: 'user', content: `${prompt}\n\nAnswer with JSON only.` }] }) });
  } catch { throw fail(502, 'The free AI address did not answer.'); }
  if (r.status === 429) throw fail(503, 'The free AI limit is used up for now. Try again later.');
  if (!r.ok) throw fail(502, `The free AI address answered ${r.status}.`);
  let out; try { out = JSON.parse((await r.json()).choices[0].message.content.replace(/^\s*```(?:json)?|```\s*$/g, '')); } catch { throw fail(502, 'The free AI did not answer in the right format.'); }
  for (const k of schema.required) if (!out || !Object.hasOwn(out, k)) throw fail(502, `The free AI left out "${k}".`);
  return out;
}

async function ask({ prompt, schema }, user) {
  const day = new Date().toISOString().slice(0, 10), u = q.user.get(user), used = u.ai_day === day ? u.ai_used : 0;
  if (used >= AI_DAILY) throw fail(429, `This account has used its ${AI_DAILY} AI steps for today.`);
  q.ai.run(day, used + 1, user);
  if (!claude) return askFree(prompt, schema);
  let res;
  try {
    res = await claude.beta.messages.create({
      model: MODEL, max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
      output_config: { effort: 'low', format: { type: 'json_schema', schema } },
      messages: [{ role: 'user', content: prompt }],
    });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw fail(502, 'The server\'s Anthropic key was not accepted.');
    if (e instanceof Anthropic.RateLimitError) throw fail(503, 'Claude is busy. Try again shortly.');
    if (e instanceof Anthropic.APIError) { console.error(e); throw fail(502, 'Claude could not be reached.'); }
    throw e;
  }
  if (res.stop_reason === 'refusal') throw fail(422, 'Claude declined this request.');
  if (res.stop_reason !== 'end_turn') throw fail(502, 'Claude did not finish its answer.');
  return JSON.parse(res.content.filter(b => b.type === 'text').map(b => b.text).join(''));
}

const adapters = user => ({
  ai: async (type, p) => engine === 'built-in' ? think(type, p) : ask(aiRequest(type, p), user),
  http: outbound,
  sleep: ms => new Promise(r => setTimeout(r, ms)),
  save: (table, row) => { q.addRow.run(user, table.slice(0, 80), Date.now(), JSON.stringify(row)); },
  async email({ to, subject, body }) {
    if (!env.RESEND_API_KEY || !env.MAIL_FROM) throw new Error('Email is not set up. Set RESEND_API_KEY and MAIL_FROM on the server.');
    const r = await outbound({ method: 'POST', url: 'https://api.resend.com/emails', headers: { Authorization: `Bearer ${env.RESEND_API_KEY}` }, body: JSON.stringify({ from: env.MAIL_FROM, to: [to], subject, text: body }) });
    if (r.status >= 400) throw new Error(`Resend answered ${r.status}: ${r.body?.message || ''}`);
    return { sent: true, to };
  },
});

/* ---------- Running ---------- */

const busy = new Map(); // user -> runs in progress
async function execute(row, start, input) {
  if ((busy.get(row.user) || 0) >= 5) throw fail(429, 'Five runs are already going. Try again shortly.');
  busy.set(row.user, (busy.get(row.user) || 0) + 1);
  const wf = JSON.parse(row.doc);
  try {
    const r = await run(wf, { input, start, adapters: adapters(row.user) });
    q.addRun.run(row.user, row.id, wf.name, start || 'manual', r.status, r.at, r.ms, JSON.stringify({ steps: r.steps, taken: r.taken }));
    q.trimRuns.run(row.user);
    return { ...r, name: wf.name, source: start || 'manual', workflow: row.id };
  } finally { const n = busy.get(row.user) - 1; n ? busy.set(row.user, n) : busy.delete(row.user); }
}
const every = wf => { const s = wf.nodes.find(n => n.type === 'schedule'); return s ? Math.min(525600, Math.max(1, Number(s.params.minutes) || 60)) * 60000 : null; };
function tick() {
  for (const row of q.due.all(Date.now())) {
    q.bump.run(Date.now() + every(JSON.parse(row.doc)), row.id);
    execute(row, 'schedule', { at: new Date().toISOString() }).catch(e => console.error('Scheduled run:', e.message));
  }
  q.sweep.run(Date.now());
}

/* ---------- Web ---------- */

const hits = new Map(); // small fixed-window limiter
function limit(key, max, ms) {
  const now = Date.now(), h = hits.get(key);
  if (hits.size > 10000) for (const [k, v] of hits) if (v.until < now) hits.delete(k);
  if (!h || h.until < now) return void hits.set(key, { n: 1, until: now + ms });
  if (++h.n > max) throw fail(429, 'Too many tries. Wait a few minutes.');
}
async function json(req, max = 512000) {
  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) throw fail(415, 'Send JSON with Content-Type: application/json.');
  const parts = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > max) throw fail(413, 'That is too large.'); parts.push(c); }
  let v; try { v = JSON.parse(Buffer.concat(parts).toString() || '{}'); } catch { throw fail(400, 'That is not valid JSON.'); }
  if (!v || typeof v !== 'object') throw fail(400, 'Send a JSON object.');
  return v;
}
const cookie = req => /(?:^|;\s*)sid=([\w-]+)/.exec(req.headers.cookie || '')?.[1];
function signIn(res, user) {
  const id = token(), days = 30;
  q.addSession.run(sha(id), user, Date.now() + days * 864e5);
  res.setHeader('Set-Cookie', `sid=${id}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${days * 86400}${env.SECURE_COOKIES === '1' ? '; Secure' : ''}`);
}
const pub = row => ({ ...JSON.parse(row.doc), id: row.id, live: !!row.live, hook: row.hook });

async function api(req, res, url) {
  const [, , what, id, act] = url.pathname.split('/'), key = `${req.method} ${what}`;
  const user = cookie(req) ? q.session.get(sha(cookie(req)), Date.now()) : null;
  if (key === 'GET me') return { user: user ? { email: user.email } : null, engine, signup };
  if (key === 'POST signup' || key === 'POST login') {
    limit(`auth:${req.socket.remoteAddress}`, 200, 600000); // behind a host's proxy everyone shares this one
    const b = await json(req), email = String(b.email || '').trim().toLowerCase(), pass = String(b.password || '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) throw fail(400, 'Enter a full email address.');
    if (pass.length < 10 || pass.length > 200) throw fail(400, 'Use a password of at least 10 characters.');
    limit(`email:${email}`, 10, 600000);
    if (key === 'POST signup') {
      if (signup === 'closed') throw fail(403, 'New accounts are closed. The owner can set INVITE_CODE to open them.');
      const same = timingSafeEqual(Buffer.from(sha(String(b.invite || '').trim())), Buffer.from(sha(INVITE)));
      if (signup === 'invite' && !same) throw fail(403, 'That invite code is not right.');
    }
    const known = q.userBy.get(email);
    if (key === 'POST signup') {
      if (known) throw fail(409, 'That email already has an account. Sign in instead.');
      const salt = token(), hash = (await kdf(pass, salt, 32)).toString('hex');
      let made; try { made = q.addUser.run(email, salt, hash); } catch { throw fail(409, 'That email already has an account. Sign in instead.'); }
      signIn(res, made.lastInsertRowid);
    } else {
      const got = await kdf(pass, known?.salt || 'none', 32);
      if (!known || !timingSafeEqual(got, Buffer.from(known.hash, 'hex'))) throw fail(401, 'That email and password do not match.');
      signIn(res, known.id);
    }
    return { user: { email }, engine, signup };
  }
  if (!user) throw fail(401, 'Sign in first.');
  switch (key) {
    case 'POST logout': await json(req); q.endSession.run(sha(cookie(req))); res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0'); return { ok: true };
    case 'GET workflows': return q.flows.all(user.id).map(pub);
    case 'PUT workflows': {
      const b = await json(req);
      if (!/^[\w-]{8,64}$/.test(id || '')) throw fail(400, 'Bad workflow id.');
      const wf = { name: String(b.name || 'Untitled').slice(0, 80), sample: b.sample && typeof b.sample === 'object' ? b.sample : {}, nodes: b.nodes, edges: b.edges };
      const issues = validate(wf), hard = issues.filter(m => !m.includes('is empty') && m !== 'Add a start step.');
      if (hard.length) throw fail(400, hard[0]);
      if (b.live && issues.length) throw fail(400, issues[0]);
      if (b.live && !wf.nodes.some(n => ['webhook', 'schedule'].includes(n.type))) throw fail(400, 'Only a workflow that starts from a webhook or schedule can be live.');
      const old = q.flow.get(id, user.id), gap = b.live ? every(wf) : null;
      if (!old && q.flows.all(user.id).length >= 200) throw fail(400, 'An account can hold 200 workflows.');
      // Keep the current countdown unless the interval got shorter.
      const next = gap ? Math.min(old?.live && old.next ? old.next : Infinity, Date.now() + gap) : null;
      q.put.run(id, user.id, JSON.stringify(wf), b.live ? 1 : 0, old?.hook || token(), next, Date.now());
      const row = q.flow.get(id, user.id); if (!row) throw fail(409, 'That id is taken.');
      return pub(row);
    }
    case 'DELETE workflows': q.del.run(id, user.id); return { ok: true };
    case 'POST workflows': {
      const row = act === 'run' && q.flow.get(id, user.id); if (!row) throw fail(404, 'No such workflow.');
      const { input } = await json(req), wf = JSON.parse(row.doc), issues = validate(wf); if (issues.length) throw fail(400, issues[0]);
      const start = wf.nodes.find(n => TYPES[n.type].trigger).type;
      return execute(row, start, input && typeof input === 'object' ? input : {});
    }
    case 'GET runs': return q.runs.all(user.id).map(({ detail, user: _, ...r }) => ({ ...r, ...JSON.parse(detail) }));
    case 'GET records': return q.rows.all(user.id).map(r => ({ table: r.tbl, at: r.at, row: JSON.parse(r.row) }));
    case 'POST plan': {
      const text = String((await json(req)).text || '').trim().slice(0, 4000); if (!text) throw fail(400, 'Describe the workflow first.');
      if (engine === 'built-in') return draft(text);
      const j = await ask(planRequest(text), user.id);
      try { return planResult(j); } catch { throw fail(422, 'The AI\'s draft did not hold together. Try describing it another way.'); }
    }
  }
  throw fail(404, 'Nothing here.');
}

const packed = new Map(); // compressed files, by content
function gz(file, data) { const old = packed.get(file); if (old?.data.equals(data)) return old.zip; const zip = gzipSync(data); packed.set(file, { data, zip }); return zip; }
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
export const server = http.createServer(async (req, res) => {
  const send = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
  res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'same-origin');
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/api/')) return send(200, await api(req, res, url));
    if (url.pathname.startsWith('/hooks/')) {
      if (req.method !== 'POST') throw fail(405, 'Send a POST request.');
      const row = q.hook.get(url.pathname.slice(7)); if (!row) throw fail(404, 'No live workflow at this address.');
      limit(`hook:${row.id}`, 120, 60000);
      const input = await json(req);
      if (!JSON.parse(row.doc).nodes.some(n => n.type === 'webhook')) throw fail(404, 'This workflow does not start from a webhook.');
      if ((busy.get(row.user) || 0) >= 5) throw fail(429, 'Busy. Send this again shortly.');
      execute(row, 'webhook', input).catch(e => console.error('Webhook run:', e.message));
      return send(202, { accepted: true });
    }
    if (!['GET', 'HEAD'].includes(req.method)) throw fail(405, 'Not allowed.');
    const file = path.join(PUBLIC, decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
    if (!file.startsWith(PUBLIC + path.sep) || !MIME[path.extname(file)]) throw fail(404, 'Not found.');
    let data = await readFile(file).catch(() => { throw fail(404, 'Not found.'); });
    res.setHeader('Vary', 'Accept-Encoding');
    if (/\bgzip\b/.test(req.headers['accept-encoding'] || '')) { data = gz(file, data); res.setHeader('Content-Encoding', 'gzip'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)], 'Cache-Control': 'no-cache',
      'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" });
    res.end(req.method === 'HEAD' ? undefined : data);
  } catch (e) {
    if (!e.status && !(e instanceof URIError)) console.error(e);
    if (!res.headersSent) send(e.status || (e instanceof URIError ? 400 : 500), { error: e.status ? e.message : 'Something went wrong on the server.' }); else res.end();
  }
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(env.PORT || 3000);
  setInterval(tick, 10000).unref();
  server.listen(port, () => console.log(`Railhand is on http://localhost:${port}  AI: ${engine}`));
}

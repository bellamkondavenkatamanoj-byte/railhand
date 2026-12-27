// Two places to keep and run workflows: this browser (preview) or the Railhand server (signed in).
import { run } from './engine.js';
import { think, draft } from './brain.js';
import { fresh } from './templates.js';

const KEY = 'railhand-v1';
let mem = null;
const read = () => { if (mem) return mem; try { mem = JSON.parse(localStorage.getItem(KEY)); } catch { /* storage blocked */ } return mem ||= { flows: [], runs: [], records: [] }; };
const write = () => { try { localStorage.setItem(KEY, JSON.stringify(mem)); } catch { /* keep in memory */ } };
export const newId = () => 'wf-' + Array.from(crypto.getRandomValues(new Uint8Array(9)), b => b.toString(16).padStart(2, '0')).join('');

const preview = {
  ai: async (type, p) => think(type, p),
  http: async r => ({ dryRun: true, status: 200, body: {}, wouldSend: { method: r.method, url: r.url, ...(r.body && { body: r.body }) } }),
  email: async m => ({ dryRun: true, wouldSend: m }),
  save: (table, row) => { read().records.unshift({ table, row, at: Date.now() }); mem.records.length = Math.min(mem.records.length, 200); write(); },
  sleep: ms => new Promise(r => setTimeout(r, Math.min(ms, 1500))),
};
export const quiet = { ...preview, save: async () => {} }; // for the home page map

export const local = {
  kind: 'local', engine: 'built-in',
  async list() { const m = read(); if (!m.flows.length) { m.flows.push({ ...fresh('triage'), id: newId() }); write(); } return structuredClone(m.flows); },
  async save(wf) { const m = read(), i = m.flows.findIndex(x => x.id === wf.id); i < 0 ? m.flows.unshift(structuredClone(wf)) : m.flows[i] = structuredClone(wf); write(); return wf; },
  async remove(id) { const m = read(); m.flows = m.flows.filter(x => x.id !== id); write(); },
  async run(wf, input, onStep) {
    const r = await run(wf, { input, adapters: preview, onStep });
    const m = read(); m.runs.unshift({ ...r, name: wf.name, source: 'manual', workflow: wf.id }); m.runs.length = Math.min(m.runs.length, 30); write(); return r;
  },
  async runs() { return read().runs; }, async records() { return read().records; },
  async plan(text) { return draft(text); },
};

async function api(method, path, body) {
  const r = await fetch('api/' + path, { method, headers: body || method !== 'GET' ? { 'Content-Type': 'application/json' } : {}, body: method === 'GET' ? undefined : JSON.stringify(body || {}) });
  const j = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(j.error || 'The server did not answer properly.'), { status: r.status }); return j;
}
export const remote = {
  kind: 'remote', engine: 'built-in',
  list: () => api('GET', 'workflows'), save: wf => api('PUT', 'workflows/' + wf.id, wf), remove: id => api('DELETE', 'workflows/' + id),
  run: (wf, input) => api('POST', `workflows/${wf.id}/run`, { input }), runs: () => api('GET', 'runs'), records: () => api('GET', 'records'), plan: text => api('POST', 'plan', { text }),
};
export const session = {
  server: false, user: null,
  async check() { try { const r = await fetch('api/me'); if (!r.ok || !/json/.test(r.headers.get('content-type'))) return; const j = await r.json(); if (!('user' in j)) return; this.server = true; this.set(j); } catch { /* no server: preview */ } },
  set(j) { this.user = j.user; remote.engine = j.engine; this.signup = j.signup; },
  async enter(how, email, password, invite) { this.set(await api('POST', how, { email, password, invite })); },
  async leave() { await api('POST', 'logout'); this.user = null; },
};
export const store = () => session.user ? remote : local;

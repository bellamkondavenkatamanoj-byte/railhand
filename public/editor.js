import { TYPES, outs, edgeKey, defaults, validate, order, layout, list } from './engine.js';
import { h, icon, drawMap, bounds, path } from './map.js';
import { store, session, newId, claudeReady } from './store.js';
import { fresh } from './templates.js';

const $ = id => document.getElementById(id), copy = structuredClone;
let flows = [], wf = null, sel = null, last = null, view = { x: 0, y: 0, k: 1 }, busy = false, undo = [], redo = [], saveTimer, ready = null, testText = null, fieldBefore = null;
const svg = $('canvas'), world = $('world'), side = $('side');
const node = id => wf.nodes.find(n => n.id === id);

let toastTimer;
export function toast(text, label, act) {
  const t = $('toast'); t.textContent = text; t.hidden = false;
  if (label) { const b = document.createElement('button'); b.textContent = label; b.onclick = () => { t.hidden = true; act(); }; t.append(b); }
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.hidden = true, 7000);
}
const copyText = async s => { try { await navigator.clipboard.writeText(s); toast('Copied ' + (s.length > 40 ? 'to the clipboard' : s)); } catch { toast('Copying is blocked in this browser'); } };

/* ---------- Changing and saving ---------- */
const snap = () => JSON.stringify({ nodes: wf.nodes, edges: wf.edges });
function change(fn) { undo.push(snap()); if (undo.length > 100) undo.shift(); redo = []; fn(); last = null; touch(); draw(); drawSide(); }
function touch() { clearTimeout(saveTimer); saveTimer = setTimeout(save, 500); notice(); }
async function save() {
  clearTimeout(saveTimer); saveTimer = null; const target = wf;
  try { const got = await store().save(target); if (got !== target) { target.live = got.live; target.hook = got.hook; } return true; }
  catch (e) { notice(`Not saved: ${e.message}`); if (target.live) { target.live = false; $('live').checked = false; } return false; }
}
function step(from, to) { if (!from.length) return; to.push(snap()); Object.assign(wf, JSON.parse(from.pop())); if (!node(sel)) sel = null; last = null; touch(); draw(); drawSide(); }

function notice(bad) {
  const issues = validate(wf), el = $('notice');
  el.classList.toggle('bad', !!bad);
  el.textContent = bad || (issues.length ? issues[0] + (issues.length > 1 ? ` And ${issues.length - 1} more to fix.` : '') :
    session.user ? (store().ai ? 'Runs go out for real: messages are sent and addresses are called.' : 'Runs go out for real. AI steps need an Anthropic key on the server.') :
    `Preview: ${store().ai ? 'Claude answers the AI steps, but ' : 'AI steps give sample answers, and '}messages and requests are shown, not sent. Work is kept in this browser.${session.server ? ' Sign in to run for real.' : ''}`);
}

/* ---------- Drawing ---------- */
function place() { world.setAttribute('transform', `translate(${view.x} ${view.y}) scale(${view.k})`); }
function draw(state = last) {
  const had = document.activeElement?.closest?.('#world .node')?.dataset.node;
  world.innerHTML = drawMap(wf, { selected: sel, ports: true, state });
  if (had) world.querySelector(`[data-node="${CSS.escape(had)}"]`)?.focus({ preventScroll: true });
  $('undo').disabled = !undo.length; $('redo').disabled = !redo.length;
}
function fit() {
  const r = svg.getBoundingClientRect(); if (!r.width) return; const b = bounds(wf);
  view.k = Math.min(1.15, Math.max(.35, Math.min(r.width / b.w, (r.height - 50) / b.h)));
  view.x = (r.width - b.w * view.k) / 2 - b.x * view.k; view.y = (r.height - 50 - b.h * view.k) / 2 - b.y * view.k; place();
}
function zoom(f, cx, cy) {
  const r = svg.getBoundingClientRect(); cx ??= r.width / 2; cy ??= r.height / 2; const k = Math.min(2.2, Math.max(.3, view.k * f));
  view.x = cx - (cx - view.x) * k / view.k; view.y = cy - (cy - view.y) * k / view.k; view.k = k; place();
}
function drawPalette() {
  const groups = Object.groupBy ? Object.groupBy(Object.keys(TYPES), k => TYPES[k].group) : Object.keys(TYPES).reduce((o, k) => ((o[TYPES[k].group] ??= []).push(k), o), {});
  $('palette').innerHTML = Object.entries(groups).map(([g, ks]) => `<h3>${g}</h3>` + ks.map(k => `<button data-add="${k}" title="${h(TYPES[k].about)}">${icon(k)}${TYPES[k].label}</button>`).join('')).join('');
}
function drawPick() { $('pick').innerHTML = flows.map(f => `<option value="${h(f.id)}" ${f.id === wf.id ? 'selected' : ''}>${h(f.name)}</option>`).join(''); $('wf-name').value = wf.name; }

const before = id => { const got = new Set(), go = x => wf.edges.filter(e => e.to === x).forEach(e => { if (!got.has(e.from)) { got.add(e.from); go(e.from); } }); go(id); return wf.nodes.filter(n => got.has(n.id)); };
const gives = n => ({ classify: ['label', 'reason'], extract: list(n.params.fields).map(x => x.replace(/\W+/g, '_')), write: ['text'], if: ['result'], switch: ['result'], http: ['status', 'body'], set: String(n.params.pairs).split('\n').map(l => l.split('=')[0].trim()).filter(Boolean) })[n.type] || [];
const field = (n, x) => {
  const v = n.params[x.key] ?? '', a = `id="p-${x.key}" data-param="${x.key}"`;
  return `<label>${x.label}${x.optional ? ' (optional)' : ''}${x.kind === 'area' ? `<textarea ${a} rows="${Math.min(8, Math.max(2, String(v).split('\n').length + 1))}">${h(v)}</textarea>` : x.kind === 'select' ? `<select ${a}>${Object.entries(x.options).map(([k, t]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${t}</option>`).join('')}</select>` : `<input ${a} value="${h(v)}" ${x.kind === 'number' ? 'inputmode="numeric"' : ''} placeholder="${h(x.placeholder || '')}">`}</label>`;
};
const STATUS = { ok: 'Done', dry: 'Dry run', error: 'Failed', skipped: 'Not reached' };
export const logRows = r => r.steps.map(s => {
  const row = `<b>${h(s.name)}</b><span class="tag ${s.status}">${STATUS[s.status]}</span><small>${s.status === 'skipped' ? '' : s.ms < 1000 ? s.ms + ' ms' : (s.ms / 1000).toFixed(1) + ' s'}</small>`;
  return s.status === 'skipped' ? `<div class="line">${row}</div>` : `<details><summary>${row}</summary>${s.error ? `<p class="err">${h(s.error)}${s.tries > 1 ? ` (tried ${s.tries} times)` : ''}</p>` : ''}<pre tabindex="0">${h(JSON.stringify(s.output ?? null, null, 2))}</pre></details>`;
}).join('');

function drawSide() {
  const n = node(sel);
  if (!n) {
    side.innerHTML = `<h2>Test data</h2><p class="small">Goes in at the start step when you press Run.</p><label for="sample" class="vh">Test data as JSON</label><textarea id="sample" rows="8" spellcheck="false">${h(testText ?? JSON.stringify(wf.sample, null, 2))}</textarea><p class="err" id="sample-err" role="alert"></p>
      ${last?.result ? `<h3>Last run</h3><div class="log">${logRows(last.result)}</div>` : '<p>Select a stop to change its settings, or press Run to send the test data through.</p>'}
      <button class="btn quiet" id="copy-json">Copy workflow as JSON</button>`;
    return;
  }
  const t = TYPES[n.type], done = last?.result?.steps.find(s => s.id === n.id), after = wf.edges.filter(e => e.from === n.id), free = wf.nodes.filter(m => m.id !== n.id && !TYPES[m.type].trigger);
  const refs = t.trigger ? [] : [...Object.keys(wf.sample || {}).map(k => `{{trigger.${k}}}`), ...before(n.id).flatMap(m => gives(m).map(k => `{{${m.id}.${k}}}`))];
  side.innerHTML = `<h2>${h(n.name)}</h2><p class="small">${t.about} Its id is <code>${h(n.id)}</code>.</p>
    <label>Name<input id="n-name" value="${h(n.name)}" maxlength="60"></label>
    ${n.type === 'webhook' ? (wf.hook ? `<label>Address<input id="hook" readonly value="${h(new URL('hooks/' + wf.hook, location.href.split('#')[0]).href)}"></label><button class="btn quiet" id="copy-hook">Copy address</button><p class="small">${wf.live ? 'Listening now.' : 'Answers once the workflow is live.'}</p>` : '<p class="small">The address appears once you are signed in to a Railhand server.</p>') : ''}
    ${t.fields.map(x => field(n, x)).join('')}
    ${refs.length ? `<h3>Values you can use</h3><div class="refs">${refs.map(r => `<button data-copy="${h(r)}">${h(r)}</button>`).join('')}</div>` : ''}
    <h3>Next stops</h3><ul class="links">${after.map(e => `<li><span>${e.out === 'out' ? '' : `<b>${h(e.out)}</b> to `}${h(node(e.to).name)}</span><button data-cut="${h(edgeKey(e))}">Remove</button></li>`).join('') || '<li>None yet</li>'}</ul>
    ${free.length ? `<label>Connect to<select id="connect"><option value="">Choose a stop</option>${outs(n).flatMap(o => free.filter(m => !after.some(e => e.out === o && e.to === m.id)).map(m => `<option value="${h(JSON.stringify([o, m.id]))}">${o === 'out' ? '' : h(o) + ': '}${h(m.name)}</option>`)).join('')}</select></label>` : ''}
    ${t.trigger ? '' : `<h3>If it fails</h3><label>Try again<select id="p-retries" data-param="retries">${[0, 1, 2, 3, 5].map(v => `<option value="${v}" ${+n.params.retries === v ? 'selected' : ''}>${v ? v + (v > 1 ? ' times' : ' time') : 'No'}</option>`).join('')}</select></label><label>Then<select id="p-onError" data-param="onError"><option value="stop">Stop the run</option><option value="continue" ${n.params.onError === 'continue' ? 'selected' : ''}>Carry on</option></select></label>`}
    ${done && done.status !== 'skipped' ? `<h3>Last output</h3>${done.error ? `<p class="err">${h(done.error)}</p>` : ''}<pre tabindex="0">${h(JSON.stringify(done.output ?? null, null, 2))}</pre>` : ''}
    <div class="row"><button class="btn quiet" id="dup">Duplicate</button><button class="btn quiet" id="del">Delete</button></div>`;
}
function select(id) { sel = id; draw(); drawSide(); }

/* ---------- Editing ---------- */
function add(type, params, name, near) {
  let i = 1; const base = { if: 'check', switch: 'route' }[type] || type; let id = base; while (node(id)) id = base + ++i;
  change(() => {
    const from = near || node(sel) || wf.nodes.at(-1), n = { id, type, name: name || TYPES[type].label, params: { ...defaults(type), ...params }, x: 0, y: 0 };
    if (from) {
      const o = outs(from), used = wf.edges.filter(e => e.from === from.id).map(e => e.out), out = o.find(x => !used.includes(x)) || o[0];
      n.x = from.x + 200; n.y = from.y + (o.indexOf(out) - (o.length - 1) / 2) * 110;
      while (wf.nodes.some(m => Math.abs(m.x - n.x) < 120 && Math.abs(m.y - n.y) < 90)) n.y += 110;
      if (!TYPES[type].trigger && !near) wf.edges.push({ from: from.id, out, to: id });
    }
    wf.nodes.push(n); sel = id;
  });
  const r = svg.getBoundingClientRect(), n = node(id), x = n.x * view.k + view.x, y = n.y * view.k + view.y;
  if (x < 60 || x > r.width - 60 || y < 40 || y > r.height - 110) fit();
}
function connect(from, out, to) {
  if (from === to || TYPES[node(to).type].trigger) return toast('Nothing can lead into a start step or back into itself');
  const e = { from, out, to }; if (wf.edges.some(x => edgeKey(x) === edgeKey(e))) return;
  if (!order({ nodes: wf.nodes, edges: [...wf.edges, e] })) return toast('That would make a loop, and loops are not supported');
  change(() => wf.edges.push(e));
}
function removeNode(id) { change(() => { wf.nodes = wf.nodes.filter(n => n.id !== id); wf.edges = wf.edges.filter(e => e.from !== id && e.to !== id); if (sel === id) sel = null; }); toast('Step deleted', 'Undo', () => step(undo, redo)); }
const cutEdge = k => { change(() => { wf.edges = wf.edges.filter(e => edgeKey(e) !== k); }); toast('Line removed', 'Undo', () => step(undo, redo)); };

const at = e => { const r = svg.getBoundingClientRect(); return { x: (e.clientX - r.left - view.x) / view.k, y: (e.clientY - r.top - view.y) / view.k }; };
const fingers = new Map(); let drag = null;
svg.addEventListener('pointerdown', e => {
  if (busy || e.button) return; svg.setPointerCapture(e.pointerId); fingers.set(e.pointerId, e);
  if (fingers.size === 2) { drag = { kind: 'pinch' }; return; }
  const g = e.target.closest('.node'), port = e.target.closest('.port'), edge = e.target.closest('.edge'), p = at(e);
  if (port) drag = { kind: 'wire', from: g.dataset.node, out: port.dataset.port };
  else if (g) { const n = node(g.dataset.node); drag = { kind: 'node', n, dx: n.x - p.x, dy: n.y - p.y, was: snap() }; }
  else drag = { kind: 'pan', x: e.clientX - view.x, y: e.clientY - view.y, edge: edge?.dataset.edge };
  drag.sx = e.clientX; drag.sy = e.clientY;
});
svg.addEventListener('pointermove', e => {
  if (!drag) return;
  if (drag.kind === 'pinch') {
    const [a, b] = [...fingers.values()], d0 = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY); fingers.set(e.pointerId, e); const [c, d] = [...fingers.values()]; if (!d) return;
    const r = svg.getBoundingClientRect(); return zoom(Math.hypot(c.clientX - d.clientX, c.clientY - d.clientY) / (d0 || 1), (c.clientX + d.clientX) / 2 - r.left, (c.clientY + d.clientY) / 2 - r.top);
  }
  if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 5) return; drag.moved = true;
  if (drag.kind === 'node') wf.edges.forEach(x => { if (x.from === drag.n.id || x.to === drag.n.id) delete x.lane; });
  const p = at(e);
  if (drag.kind === 'pan') { view.x = e.clientX - drag.x; view.y = e.clientY - drag.y; place(); }
  else if (drag.kind === 'node') { drag.n.x = Math.round((p.x + drag.dx) / 10) * 10; drag.n.y = Math.round((p.y + drag.dy) / 10) * 10; draw(); }
  else { draw(); const w = document.createElementNS('http://www.w3.org/2000/svg', 'path'); w.setAttribute('class', 'wire'); w.setAttribute('d', path(node(drag.from), p)); world.append(w); }
});
const lift = e => {
  fingers.delete(e.pointerId); const d = drag; drag = null; if (!d || d.kind === 'pinch') return;
  if (e.type === 'pointercancel') return draw();
  if (d.kind === 'wire') { const p = at(e), hit = wf.nodes.find(n => Math.hypot(n.x - p.x, n.y - p.y) < 42); draw(); if (d.moved && hit) connect(d.from, d.out, hit.id); else if (!d.moved) select(d.from); }
  else if (d.kind === 'node') { if (d.moved) { undo.push(d.was); redo = []; touch(); draw(); } else select(d.n.id); }
  else if (!d.moved) d.edge ? toast('Line selected', 'Remove', () => cutEdge(d.edge)) : select(null);
};
svg.addEventListener('pointerup', lift); svg.addEventListener('pointercancel', lift);
svg.addEventListener('wheel', e => { if (!e.ctrlKey && !e.metaKey) return; e.preventDefault(); const r = svg.getBoundingClientRect(); zoom(Math.exp(-e.deltaY / 300), e.clientX - r.left, e.clientY - r.top); }, { passive: false });
world.addEventListener('keydown', e => {
  const id = e.target.closest('.node')?.dataset.node; if (!id || busy) return; const n = node(id), mv = { ArrowLeft: [-10, 0], ArrowRight: [10, 0], ArrowUp: [0, -10], ArrowDown: [0, 10] }[e.key];
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(id); }
  else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); removeNode(id); }
  else if (mv) { e.preventDefault(); undo.push(snap()); redo = []; n.x += mv[0]; n.y += mv[1]; touch(); draw(); }
});
addEventListener('keydown', e => {
  if (document.querySelector('[data-view=app]').hidden || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'z' || /INPUT|TEXTAREA/.test(e.target.tagName) || document.querySelector('dialog[open]') || busy) return;
  e.preventDefault(); e.shiftKey ? step(redo, undo) : step(undo, redo);
});
addEventListener('pagehide', () => { if (saveTimer) save(); });

/* Settings panel: typing edits in place, and one undo covers a whole field. */
side.addEventListener('focusin', () => { fieldBefore = snap(); });
side.addEventListener('input', e => {
  const n = node(sel), t = e.target;
  if (t.id === 'sample') { testText = t.value; try { const v = JSON.parse(t.value); if (!v || typeof v !== 'object' || Array.isArray(v)) throw 0; wf.sample = v; $('sample-err').textContent = ''; touch(); } catch { $('sample-err').textContent = 'This is not a JSON object yet. The last good version will be used.'; } return; }
  if (!n) return;
  if (t.id === 'n-name') n.name = t.value || TYPES[n.type].label; else if (t.dataset.param) n.params[t.dataset.param] = t.value; else return;
  touch(); draw();
});
side.addEventListener('change', e => {
  const n = node(sel), t = e.target; if (!n) return;
  if (t.id === 'connect') { if (t.value) { const [o, to] = JSON.parse(t.value); connect(n.id, o, to); } return; }
  const ok = outs(n); wf.edges = wf.edges.filter(x => x.from !== n.id || ok.includes(x.out)); // branches that were renamed away
  if (fieldBefore && fieldBefore !== snap()) { undo.push(fieldBefore); redo = []; fieldBefore = snap(); draw(); }
});
side.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b || busy) return; const n = node(sel);
  if (b.dataset.copy) copyText(b.dataset.copy); else if (b.dataset.cut) cutEdge(b.dataset.cut);
  else if (b.id === 'copy-hook') copyText($('hook').value); else if (b.id === 'copy-json') copyText(JSON.stringify({ name: wf.name, sample: wf.sample, nodes: wf.nodes, edges: wf.edges }, null, 2));
  else if (b.id === 'dup') add(n.type, copy(n.params), n.name, n); else if (b.id === 'del') removeNode(n.id);
});

/* ---------- Running ---------- */
const nap = ms => new Promise(r => setTimeout(r, matchMedia('(prefers-reduced-motion:reduce)').matches ? 0 : ms));
/** Turns engine progress into map states; also used by the home page. */
export function follow(paint, pace = 420) {
  const st = { steps: {}, taken: new Set(), moving: new Set() };
  return { st, async onStep(s, edges) {
    st.steps[s.id] = s.status;
    if (s.status === 'running') { st.moving = new Set(edges); paint(st); await nap(pace); st.moving.forEach(k => st.taken.add(k)); st.moving = new Set(); }
    paint(st);
  }, end(r) { r.steps.forEach(s => st.steps[s.id] = s.status); r.taken.forEach(k => st.taken.add(k)); st.result = r; paint(st); } };
}
async function go() {
  const issues = validate(wf); if (issues.length) return notice(issues[0]);
  busy = true; $('run').disabled = true; $('run').textContent = 'Running'; const f = follow(draw), target = wf;
  try {
    if (!await save()) return;
    const r = await store().run(target, target.sample || {}, f.onStep);
    if (session.user) for (const s of r.steps) if (s.status !== 'skipped') { await f.onStep({ id: s.id, status: 'running' }, r.taken.filter(k => k.endsWith('|' + s.id))); await f.onStep(s, []); }
    f.end(r); last = f.st; const bad = r.steps.find(s => s.status === 'error');
    if (r.status === 'error') { sel = bad.id; notice(`${bad.name} failed: ${bad.error}`); } else { sel = null; notice(); toast(r.status === 'dry' ? 'Dry run finished' : 'Run finished'); }
  } catch (e) { notice(e.message); last = null; }
  finally { busy = false; $('run').disabled = false; $('run').textContent = 'Run'; draw(); drawSide(); }
}

/* ---------- Switching, tabs, account ---------- */
function open(id) {
  if (saveTimer) save();
  wf = flows.find(f => f.id === id) || flows[0]; if (wf.nodes.some(n => typeof n.x !== 'number')) layout(wf);
  sel = null; last = null; undo = []; redo = []; testText = null; drawPick(); $('live').checked = !!wf.live; notice(); draw(); drawSide(); fit(); tab('edit');
}
export async function addFlow(doc) { await start(); if (busy) return; const f = { ...copy(doc), id: newId(), live: false }; delete f.hook; flows.unshift(f); open(f.id); await save(); drawSide(); }
async function tab(name) {
  document.querySelectorAll('[data-tab]').forEach(b => b.setAttribute('aria-selected', b.dataset.tab === name));
  document.querySelectorAll('[data-pane]').forEach(p => p.hidden = p.dataset.pane !== name);
  if (name === 'edit') return fit();
  const pane = document.querySelector(`[data-pane=${name}]`); pane.innerHTML = '<p>Loading</p>';
  try {
    const rows = await store()[name](), when = t => new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
    if (name === 'runs') pane.innerHTML = rows.map((r, i) => `<details class="run-item" ${i ? '' : 'open'}><summary><b>${h(r.name)}</b><span class="tag ${r.status}">${STATUS[r.status]}</span><span class="small">${when(r.at)}, ${h(r.source)}, ${(r.ms / 1000).toFixed(1)} s</span></summary><div class="log">${logRows(r)}</div></details>`).join('') || '<p>No runs yet. Press Run and each step will be listed here with what it returned.</p>';
    else {
      const tables = {}; for (const r of rows) (tables['t:' + r.table] ??= []).push(r);
      pane.innerHTML = Object.entries(tables).map(([t, rs]) => { const cols = [...new Set(rs.flatMap(r => Object.keys(r.row)))]; return `<h2>${h(t.slice(2))}</h2><div class="scroll"><table><thead><tr><th>Saved</th>${cols.map(c => `<th>${h(c)}</th>`).join('')}</tr></thead><tbody>${rs.map(r => `<tr><td>${when(r.at)}</td>${cols.map(c => { const v = r.row[c]; return `<td>${h(v && typeof v === 'object' ? JSON.stringify(v) : v)}</td>`; }).join('')}</tr>`).join('')}</tbody></table></div>`; }).join('') || '<p>No records yet. A Save record step puts its rows here.</p>';
    }
  } catch (e) { pane.innerHTML = `<p class="err">${h(e.message)}</p>`; }
}
async function load() {
  try { flows = await store().list(); } catch (e) { if (e.status !== 401) throw e; session.user = null; flows = await store().list(); }
  if (!flows.length) { flows = [{ ...fresh('triage'), id: newId(), live: false }]; await store().save(flows[0]).then(got => Object.assign(flows[0], { hook: got.hook })); }
  $('account').hidden = !session.server; $('account').textContent = session.user ? 'Sign out' : 'Sign in'; $('account').title = session.user?.email || ''; $('live-wrap').hidden = !session.user;
  open(flows[0].id);
}
export const start = () => ready ??= (async () => { drawPalette(); await session.check(); await load(); claudeReady.then(() => notice()); })();
export const shown = () => start().then(fit, e => { ready = null; $('notice').textContent = `The editor could not load: ${e.message}`; });

export async function planInto(text, err, btn) {
  if (!text.trim()) return err('Describe what should happen first.');
  const was = btn.textContent; btn.disabled = true; btn.textContent = 'Drawing';
  try { await start(); await claudeReady; const doc = await store().plan(text); await addFlow(doc); return true; } catch (e) { err(e.message); } finally { btn.disabled = false; btn.textContent = was; }
}

$('palette').onclick = e => { const b = e.target.closest('[data-add]'); if (b && !busy) add(b.dataset.add); };
$('pick').onchange = e => busy ? drawPick() : open(e.target.value);
$('wf-name').oninput = e => { wf.name = e.target.value || 'Untitled'; const o = $('pick').selectedOptions[0]; if (o) o.textContent = wf.name; touch(); };
$('undo').onclick = () => busy || step(undo, redo); $('redo').onclick = () => busy || step(redo, undo);
$('tidy').onclick = () => { if (!busy) { change(() => layout(wf)); fit(); } };
$('zin').onclick = () => zoom(1.25); $('zout').onclick = () => zoom(.8); $('fit').onclick = fit; $('run').onclick = go;
$('new').onclick = () => { if (busy) return; $('ask-err').textContent = ''; $('dlg-new').showModal(); };
$('blank').onclick = () => { $('dlg-new').close(); addFlow({ name: 'New workflow', sample: { message: 'Hello' }, nodes: [{ id: 'start', type: 'manual', name: 'Start', params: {}, x: 0, y: 0 }], edges: [] }); };
$('import').onclick = async () => {
  const say = m => $('ask-err').textContent = m; let j; try { j = JSON.parse($('ask-app-text').value); } catch { return say('Paste a copied workflow into the box above, then press Paste JSON.'); }
  const hard = validate(j).filter(m => !m.includes('is empty')); if (hard.length) return say(hard[0]);
  $('ask-app-text').value = ''; $('dlg-new').close();
  addFlow({ name: String(j.name || 'Imported').slice(0, 80), sample: j.sample && typeof j.sample === 'object' ? j.sample : {}, edges: j.edges.map(e => ({ from: e.from, out: String(e.out), to: e.to })), nodes: j.nodes.map(n => ({ id: n.id, type: n.type, name: String(n.name), params: { ...defaults(n.type), ...n.params }, ...(Number.isFinite(n.x) && Number.isFinite(n.y) && { x: n.x, y: n.y }) })) });
};
$('ask-app').onsubmit = async e => { e.preventDefault(); $('ask-err').textContent = ''; if (await planInto($('ask-app-text').value, m => $('ask-err').textContent = m, $('ask-go'))) { $('ask-app-text').value = ''; $('dlg-new').close(); } };
$('del-wf').onclick = async () => {
  if (busy) return; const gone = wf; clearTimeout(saveTimer); saveTimer = null;
  try { await store().remove(gone.id); } catch (e) { return notice(e.message); }
  flows = flows.filter(f => f !== gone); if (!flows.length) await load(); else open(flows[0].id);
  toast(`${gone.name} deleted`, 'Undo', () => addFlow(gone));
};
$('live').onchange = async e => { wf.live = e.target.checked; if (await save()) toast(wf.live ? 'Live. It now runs by itself' : 'Switched off'); drawSide(); };
$('account').onclick = async () => { if (busy) return; if (saveTimer) await save(); if (session.user) { await session.leave().catch(() => { session.user = null; }); return load(); } $('auth-err').textContent = ''; $('invite-row').hidden = session.signup !== 'invite'; $('signup').hidden = session.signup === 'closed'; $('dlg-auth').showModal(); };
$('auth').onsubmit = async e => { e.preventDefault(); const b = e.submitter; b.disabled = true; try { await session.enter(b.value || 'login', $('email').value, $('password').value, $('invite').value); $('password').value = ''; $('dlg-auth').close(); await load(); } catch (x) { $('auth-err').textContent = x.message; } finally { b.disabled = false; } };
document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => b.closest('dialog').close());
document.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => busy || tab(b.dataset.tab));

// A new version of the page reloads it: keep what was being typed. Workflows save themselves.
const typed = ['ask-app-text', 'ask-home-text', 'per-day'], hot = window.claude?.hot;
hot?.snapshot(() => Object.fromEntries(typed.map(i => [i, $(i).value])));
const back = d => typed.forEach(i => { if (d?.[i]) { $(i).value = d[i]; $(i).dispatchEvent(new Event('input')); } }); hot?.ready ? hot.ready(back) : back(hot?.data);

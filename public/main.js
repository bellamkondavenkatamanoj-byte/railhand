import { TYPES, run } from './engine.js';
import { TEMPLATES, fresh } from './templates.js';
import { h, icon, still } from './map.js';
import { quiet } from './store.js';
import { shown, addFlow, planInto, follow, logRows, toast } from './editor.js';

const $ = id => document.getElementById(id);

/* Pages */
const views = [...document.querySelectorAll('[data-view]')];
function route(ev) {
  const name = views.some(v => v.dataset.view === location.hash.slice(1)) ? location.hash.slice(1) : 'home';
  if (location.hash === '#main') return;
  views.forEach(v => v.hidden = v.dataset.view !== name);
  document.querySelectorAll('header nav a').forEach(a => a.hash === '#' + name ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'));
  if (ev) { scrollTo(0, 0); $('main').focus({ preventScroll: true }); }
  if (name === 'app') shown();
}
addEventListener('hashchange', route);

/* Home: a real run of the triage template with keyword matching in place of Claude */
const MSGS = { 'Charged twice': 'I was charged twice this month. Can I get a refund?', 'Page is broken': 'The export page is stuck on a blank screen, looks like a bug.', 'Wants a demo': 'Could we get a demo and a quote for 40 seats?', 'Something else': 'Hello, do you have an office in Lisbon?' };
const demo = fresh('triage'), paintDemo = st => { $('hero-map').innerHTML = still(demo, 'Support triage workflow', st); }; let turn = 0;
demo.nodes.find(n => n.id === 'classify').params.labels = 'Other, Billing, Bug, Sales';
$('hero-msgs').innerHTML = Object.keys(MSGS).map(k => `<button class="chip" aria-pressed="false">${k}</button>`).join('');
async function send(b, pace) {
  const mine = ++turn, message = MSGS[b.textContent];
  document.querySelectorAll('#hero-msgs .chip').forEach(c => c.setAttribute('aria-pressed', c === b));
  $('hero-log').textContent = `“${message}”`;
  const f = follow(st => mine === turn && paintDemo(st), pace), r = await run(demo, { input: { email: 'sam@example.com', message }, adapters: quiet, onStep: (s, e) => mine === turn ? f.onStep(s, e) : undefined });
  if (mine !== turn) return; f.end(r);
  const label = r.steps.find(s => s.id === 'classify').output.label, to = { Billing: 'a reply is drafted', Bug: 'an issue is opened', Sales: 'sales is told' }[label];
  $('hero-log').textContent = `“${message}” is ${label === 'Other' ? 'none of the three, so it is only logged' : `about ${label.toLowerCase()}, so ${to} and it is logged`}. This demo sorts on keywords; in the editor Claude does the reading.`;
}
$('hero-msgs').onclick = e => { const b = e.target.closest('.chip'); if (b) send(b, 420); };
send($('hero-msgs').firstElementChild, 0);

const groups = {}; for (const [k, t] of Object.entries(TYPES)) (groups[t.group] ??= []).push([k, t]);
$('kinds').innerHTML = Object.entries(groups).map(([g, ts], i) => `<div style="--c:var(--l${i})"><h3>${g}</h3><ul>${ts.map(([k, t]) => `<li>${icon(k, 28)}<div><b>${t.label}</b><span>${t.about}</span></div></li>`).join('')}</ul></div>`).join('');

{ // The failure example is a real engine run against an address that never answers.
  const wf = fresh('uptime'), r = await run(wf, { adapters: { ...quiet, sleep: async () => {}, http: async q => { if (q.method === 'GET') throw new Error('No answer within 20 seconds'); return { status: 200 }; } } });
  r.steps.forEach(s => s.ms = { start: 0, call: 40500, ok: 1, alarm: 210 }[s.id] ?? 0);
  const steps = Object.fromEntries(r.steps.map(s => [s.id, s.status]));
  $('fail-map').innerHTML = still(wf, 'Site check workflow, with the call failed and the alarm raised', { steps, taken: new Set(r.taken) }); $('fail-log').innerHTML = logRows(r);
}

/* Templates */
const card = t => `<article class="card">${still(t.wf, t.name + ' map', undefined, 40)}<h3>${h(t.name)}</h3><p>${h(t.blurb)}</p><button class="btn quiet" data-use="${t.key}">Use this<span class="vh"> template: ${h(t.name)}</span></button></article>`;
$('home-templates').innerHTML = TEMPLATES.slice(1, 4).map(card).join(''); $('all-templates').innerHTML = TEMPLATES.map(card).join('');
document.addEventListener('click', async e => { const b = e.target.closest('[data-use]'); if (!b) return; location.hash = 'app'; try { await addFlow(fresh(b.dataset.use)); } catch (x) { toast(x.message); } });
$('ask-home').onsubmit = async e => { e.preventDefault(); if (await planInto($('ask-home-text').value, toast, e.submitter)) { $('ask-home-text').value = ''; location.hash = 'app'; } };

/* Pricing */
const PLANS = [
  { name: 'Self-hosted', price: 0, runs: Infinity, per: 'on your own server', has: ['Runs limited only by your machine', 'Every step type', 'Your own Anthropic key'], go: ['Read the setup', '#docs'] },
  { name: 'Team', price: 29, runs: 10000, per: 'a month', main: true, has: ['10,000 runs a month', 'Every step type', 'Schedules from one minute'], go: ['Try the editor', '#app'] },
  { name: 'Business', price: 149, runs: 100000, per: 'a month', has: ['100,000 runs a month', 'Every step type', 'Longer run history'], go: ['Try the editor', '#app'] }];
$('plans').innerHTML = PLANS.map(p => `<article class="plan ${p.main ? 'main' : ''}"><h2>${p.name}</h2><p><strong>${p.price ? '$' + p.price : 'Free'}</strong> ${p.per}</p><ul>${p.has.map(x => `<li>${x}</li>`).join('')}</ul><a class="btn ${p.main ? '' : 'quiet'}" href="${p.go[1]}">${p.go[0]}</a></article>`).join('');
const calc = () => { const d = +$('per-day').value, m = d * 30, p = PLANS.slice(1).find(x => x.runs >= m); $('per-day-out').textContent = `${d.toLocaleString()} a day`; $('calc-out').textContent = `About ${m.toLocaleString()} runs a month, which fits ${p.name} at $${p.price}.`; };
$('per-day').oninput = calc; calc();

/* Docs */
$('reference').innerHTML = Object.entries(TYPES).map(([k, t]) => `<details><summary>${icon(k)}${t.label}</summary><p>${t.about}</p>${t.fields.length ? `<ul>${t.fields.map(x => `<li><b>${x.label}</b>${x.options ? ': ' + Object.values(x.options).join(', ') : x.optional ? ', optional' : ''}</li>`).join('')}</ul>` : ''}</details>`).join('');

route();

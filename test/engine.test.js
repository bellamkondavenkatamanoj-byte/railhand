import test from 'node:test';
import assert from 'node:assert/strict';
import { run, fill, order, validate, planResult, TYPES } from '../public/engine.js';
import { TEMPLATES, fresh } from '../public/templates.js';

const fake = over => ({ ai: async t => t === 'classify' ? { label: 'Bug', reason: 'r' } : { text: 'hi', budget: '12,000', total: '10' }, http: async () => ({ status: 200, body: '' }), email: async () => ({ sent: true }), save: async () => {}, sleep: async () => {}, ...over });
const st = r => Object.fromEntries(r.steps.map(s => [s.id, s.status]));

test('templates are valid and all run', async () => {
  for (const t of TEMPLATES) { assert.deepEqual(validate(t.wf), [], t.name); assert.equal((await run(t.wf, { input: t.wf.sample, adapters: fake() })).status, 'ok', t.name); }
});
test('only the chosen branch runs, and the join runs once', async () => {
  let saves = 0;
  const r = await run(fresh('triage'), { input: { message: 'x' }, adapters: fake({ save: async () => { saves++; } }) });
  assert.equal(st(r).bug, 'ok'); assert.equal(st(r).draft, 'skipped'); assert.equal(st(r).log, 'ok'); assert.equal(saves, 1);
});
test('failure retries, then stops or continues', async () => {
  const wf = fresh('uptime'); let calls = 0;
  const bad = fake({ http: async () => { calls++; throw new Error('down'); } });
  let r = await run(wf, { adapters: bad });
  assert.equal(calls, 3); // call with one retry, then the alarm
  assert.equal(st(r).call, 'error'); assert.equal(st(r).alarm, 'error'); assert.equal(r.status, 'error');
  wf.nodes.find(n => n.id === 'call').params.onError = 'stop';
  r = await run(wf, { adapters: bad }); assert.equal(st(r).ok, 'skipped');
});
test('fill keeps types, joins text and never reaches prototypes', () => {
  assert.equal(fill('{{a.n}}', { a: { n: 3 } }), 3);
  assert.equal(fill('x {{a.n}} {{a.zz}}', { a: { n: 3 } }), 'x 3 ');
  assert.equal(fill('{{a.constructor.name}}', { a: {} }), '');
});
test('quotes in data cannot break a JSON body', async () => {
  const wf = fresh('triage'); let body;
  await run(wf, { input: { message: 'say "hi"\n' }, adapters: fake({ http: async q => { body = q.body; return { status: 200 }; } }) });
  assert.equal(JSON.parse(body).body, 'say "hi"\n');
});
test('loops are refused', () => {
  const wf = fresh('uptime'); wf.edges.push({ from: 'alarm', out: 'out', to: 'call' });
  assert.equal(order(wf), null); assert.ok(validate(wf).length);
});
test('planned workflows are checked', () => {
  assert.throws(() => planResult({ name: 'x', nodes: [{ id: 'a', type: 'nope', name: 'a', params: [] }], edges: [] }));
  assert.throws(() => planResult({ name: 'x', nodes: [{ id: 'a', type: 'set', name: 'a', params: [] }], edges: [{ from: 'a', out: 'out', to: 'zz' }] }));
  assert.equal(Object.keys(TYPES).length, 14);
});

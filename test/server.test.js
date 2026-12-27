import test from 'node:test';
import assert from 'node:assert/strict';
process.env.DATABASE = ':memory:'; process.env.INVITE_CODE = 'let-me-in';
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_PROFILE', 'FREE_AI_URL']) delete process.env[k];
const { server, isPublic, outbound, askFree } = await import('../server.js');
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
test.after(() => server.close());
const call = async (jar, method, url, body) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(jar.c && { Cookie: jar.c }) }, body: body && JSON.stringify(body) });
  const c = r.headers.get('set-cookie'); if (c) jar.c = c.split(';')[0];
  return { status: r.status, body: await r.json() };
};
const node = (id, type, params = {}) => ({ id, type, name: id, params, x: 0, y: 0 });
const wf = { name: 'T', sample: {}, nodes: [node('start', 'webhook'), node('row', 'save', { table: 't', pairs: 'm = {{trigger.m}}' })], edges: [{ from: 'start', out: 'out', to: 'row' }] };

test('accounts, saving, running, webhooks and separation between users', async () => {
  const a = {}, b = {}, id = 'workflow-1';
  assert.equal((await call(a, 'GET', '/api/workflows')).status, 401);
  assert.equal((await call(a, 'POST', '/api/signup', { email: 'a@x.io', password: 'short' })).status, 400);
  assert.equal((await call(a, 'POST', '/api/signup', { email: 'a@x.io', password: 'longenough1' })).status, 403);
  assert.equal((await call(a, 'POST', '/api/signup', { email: 'a@x.io', password: 'longenough1', invite: 'let-me-in' })).status, 200);
  await call(b, 'POST', '/api/signup', { email: 'b@x.io', password: 'longenough1', invite: 'let-me-in' });
  assert.equal((await call({}, 'POST', '/api/login', { email: 'a@x.io', password: 'wrongwrong1' })).status, 401);
  const saved = await call(a, 'PUT', `/api/workflows/${id}`, { ...wf, live: true });
  assert.equal(saved.status, 200);
  assert.equal((await call(b, 'PUT', `/api/workflows/${id}`, wf)).status, 409);
  assert.equal((await call(b, 'POST', `/api/workflows/${id}/run`, {})).status, 404);
  const r = await call(a, 'POST', `/api/workflows/${id}/run`, { input: { m: 'one' } });
  assert.equal(r.body.status, 'ok');
  assert.equal((await call({}, 'POST', `/hooks/${saved.body.hook}`, { m: 'two' })).status, 202);
  await new Promise(r => setTimeout(r, 100));
  assert.deepEqual((await call(a, 'GET', '/api/records')).body.map(x => x.row.m), ['two', 'one']);
  assert.equal((await call(b, 'GET', '/api/records')).body.length, 0);
  assert.equal((await call(a, 'GET', '/api/runs')).body.length, 2);
  await call(a, 'PUT', `/api/workflows/${id}`, { ...wf, live: false });
  assert.equal((await call({}, 'POST', `/hooks/${saved.body.hook}`, {})).status, 404);
  assert.equal((await call(a, 'POST', '/api/plan', { text: 'every hour check https://example.com and slack us' })).body.nodes[0].type, 'schedule');
});
test('workflows cannot reach private addresses', async () => {
  for (const ip of ['127.0.0.1', '10.1.1.1', '169.254.169.254', '192.168.0.1', '::1', '::ffff:127.0.0.1', 'fd00::1', 'fe80::1', '64:ff9b::7f00:1', '2002:7f00:1::']) assert.equal(isPublic(ip), false, ip);
  for (const ip of ['8.8.8.8', '2606:4700::1111', '2001:4860:4860::8888']) assert.equal(isPublic(ip), true, ip);
  for (const url of [base, 'http://localhost/', 'http://[::1]/', 'http://2130706433/', 'file:///etc/passwd']) await assert.rejects(outbound({ method: 'GET', url }), url);
});
test('a free OpenAI-style API is asked correctly and checked', async () => {
  const http = await import('node:http'); let seen, reply = '```json\n{"text":"hi"}\n```';
  const s = http.createServer((q, r) => { let b = ''; q.on('data', c => b += c).on('end', () => { seen = { url: q.url, auth: q.headers.authorization, body: JSON.parse(b) }; r.end(JSON.stringify({ choices: [{ message: { content: reply } }] })); }); });
  await new Promise(r => s.listen(0, '127.0.0.1', r)); const api = { url: `http://127.0.0.1:${s.address().port}/v1`, model: 'm', key: 'k' };
  assert.deepEqual(await askFree('p', { required: ['text'] }, api), { text: 'hi' });
  assert.equal(seen.url, '/v1/chat/completions'); assert.equal(seen.auth, 'Bearer k'); assert.equal(seen.body.model, 'm');
  reply = '{"no":1}'; await assert.rejects(askFree('p', { required: ['text'] }, api)); s.close();
});
test('files outside the public folder are not served', async () => {
  assert.equal((await fetch(base + '/%2e%2e/server.js')).status, 404);
  assert.equal((await fetch(base + '/..%2fserver.js')).status, 404);
  assert.equal((await fetch(base + '/engine.js')).status, 200);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { think, draft, extractField } from '../public/brain.js';
import { validate } from '../public/engine.js';
import { TEMPLATES } from '../public/templates.js';

test('extract finds the facts in ordinary sentences', () => {
  const lead = 'Hi, Jo from Northwind here. We have a budget of 12,000 and want to start next month with 40 seats. jo@example.com';
  const got = think('extract', { text: lead, fields: 'name, company, budget, timing, seats, email' });
  assert.deepEqual(got, { name: 'Jo', company: 'Northwind', budget: '12000', timing: 'next month', seats: '40', email: 'jo@example.com' });
  const inv = think('extract', { text: 'Invoice 2041 from Harbour Print. Total due 1,860.00 by 30 June. Leaflets and posters.', fields: 'supplier, number, total, due_date' });
  assert.deepEqual(inv, { supplier: 'Harbour Print', number: '2041', total: '1860.00', due_date: '30 June' });
  assert.equal(extractField('colour', 'nothing here'), ''); assert.equal(extractField('colour', 'Colour: dark blue, size 4'), 'dark blue');
});
test('a step learns its own labels from examples', () => {
  const examples = 'Where is my parcel => Delivery\nThe courier never came => Delivery\nMy package has not arrived => Delivery\nThis jumper is too small => Returns\nI want to send these shoes back => Returns\nHow do I return a dress => Returns';
  assert.equal(think('classify', { text: 'the parcel still has not arrived', labels: 'Delivery, Returns', examples }).label, 'Delivery');
  assert.equal(think('classify', { text: 'can I send back these trousers', labels: 'Delivery, Returns', examples }).label, 'Returns');
});
test('writing follows the kind of request', () => {
  assert.match(think('write', { prompt: 'Write a reply to this billing question.\n\nI was charged twice, can I get a refund?' }).text, /billing team/);
  assert.ok(think('write', { prompt: 'Sum up in 8 words: The site went down at noon. We fixed it by one.' }).text.split(' ').length <= 12);
});
test('drafts from a description are valid workflows', () => {
  for (const t of ['Every 15 minutes check https://example.com and tell Slack if it is down', 'When a customer writes in, sort into billing, bug and sales, and draft a reply', 'When an invoice over 1,000 arrives email finance', 'Reply to every message', 'daily summary to slack', 'enquiries with a budget over $5,000 go to slack', 'x'])
    assert.deepEqual(validate(draft(t)).filter(m => !/address" is empty/.test(m)), [], t);
  assert.equal(draft('Every 15 minutes check https://example.com').nodes[0].params.minutes, '15');
});
test('template labels are ones the model knows', () => { for (const t of TEMPLATES) for (const n of t.wf.nodes) if (n.type === 'classify') assert.ok(think('classify', { ...n.params, text: 'I was charged twice' }).confidence > 0); });

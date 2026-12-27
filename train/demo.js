// Runs real workflows with the built-in model. No key, no network.   npm run demo
import { run } from '../public/engine.js';
import { fresh } from '../public/templates.js';
import { think, draft } from '../public/brain.js';
const saved = [], sent = [];
const adapters = { ai: async (t, p) => think(t, p), sleep: async () => {}, save: (table, row) => saved.push({ table, ...row }),
  http: async r => { sent.push(`${r.method} ${r.url.slice(0, 40)}  ${r.body}`); return { dryRun: true, status: 200, body: {} }; }, email: async m => { sent.push('email to ' + m.to); return { dryRun: true }; } };
const go = (wf, input = wf.sample) => run(wf, { input, adapters });
const path = r => r.steps.filter(s => s.status !== 'skipped').map(s => s.name).join(' > ');

console.log('1. SUPPORT TRIAGE');
for (const message of ['Two identical debits from you showed up on Friday', 'Exported files open as garbage characters', 'What are your prices for universities?', 'Can I bring my dog to your event?']) {
  const r = await go(fresh('triage'), { email: 'sam@example.com', message }), c = r.steps.find(s => s.id === 'classify').output;
  console.log(`\n"${message}"\n  ${c.label} (${Math.round(c.confidence * 100)}% sure)\n  ${path(r)}`);
  const d = r.steps.find(s => s.id === 'draft').output; if (d) console.log('  Draft reply:\n' + d.text.replace(/^/gm, '    '));
}
console.log('\n2. LEAD SORTING'); let r = await go(fresh('leads')); console.log(' ', r.steps.find(s => s.id === 'facts').output, '\n ', path(r));
console.log('\n3. INVOICE INTAKE'); r = await go(fresh('invoices')); console.log(' ', r.steps.find(s => s.id === 'read').output, '\n ', path(r));
const ask = 'Every 15 minutes check https://example.com and tell Slack if it is down';
console.log(`\n4. DRAWN FROM WORDS: "${ask}"`); for (const e of draft(ask).edges) console.log(`  ${e.from}${e.out === 'out' ? '' : ' [' + e.out + ']'} > ${e.to}`);
console.log(`\n5. OWN LABELS, LEARNED FROM 6 EXAMPLES`);
const examples = 'Where is my parcel => Delivery\nThe courier never came => Delivery\nMy package has not arrived => Delivery\nThis jumper is too small => Returns\nI want to send these shoes back => Returns\nHow do I return a dress => Returns';
for (const text of ['the parcel still has not arrived', 'can I send back these trousers']) { const o = think('classify', { text, labels: 'Delivery, Returns', examples }); console.log(`  "${text}" > ${o.label} (${Math.round(o.confidence * 100)}%)`); }
console.log(`\nRows saved: ${saved.length}`); console.table(saved); console.log(`Outgoing messages prepared, not sent: ${sent.length}`);

// Railhand's own AI. Free, no key, nothing leaves the machine.
//  classify: a softmax text classifier trained by train/train.js, plus any examples the user adds to the step
//  extract, write, plan: hand-written rules
import MODEL from './model.js';
import { TYPES, defaults, layout, list, fieldNames } from './engine.js';

/* ---------- Text to features ---------- */
const stem = w => w.length > 4 ? w.replace(/(ing|ed|es|s)$/, '') : w;
const words = text => String(text).toLowerCase().replace(/[’']/g, '').replace(/\S+@\S+/g, ' mailaddr ').replace(/[$€£]\s?[\d.,]+/g, ' money ').replace(/\d[\d.,]*/g, ' num ').match(/[a-z]+/g) || [];
export function features(text) { // word stems, pairs of stems, and "=word" for the word-vector part of the model
  const w = words(text), s = w.map(stem), out = new Set(s);
  for (let i = 1; i < s.length; i++) out.add(s[i - 1] + ' ' + s[i]);
  for (const x of w) out.add('=' + x);
  return [...out];
}
const softmax = z => { const m = Math.max(...z), e = z.map(v => Math.exp(v - m)), t = e.reduce((a, b) => a + b, 0); return e.map(v => v / t); };

/** Train by gradient descent. rows = [[text, label]]. Trains the shipped model and, on the spot, a step's own examples.
 *  With `vectors` it also learns one weight per vector dimension, then folds that back into a weight per word,
 *  so words that never appeared in training still count and the vectors need not be shipped. */
export function fit(rows, { epochs = 30, rate = 0.5, decay = 1e-4, minCount = 1, drop = 0, vectors = null, gain = 1, seed = 1 } = {}) {
  const classes = [...new Set(rows.map(r => r[1]))].sort(), C = classes.length, count = new Map(), feats = rows.map(r => features(r[0]));
  for (const f of feats) for (const k of f) count.set(k, (count.get(k) || 0) + 1);
  const W = new Map(); for (const [k, c] of count) if (c >= minCount && k[0] !== '=') W.set(k, new Float64Array(C));
  const D = vectors ? Object.values(vectors)[0].length : 0, V = classes.map(() => new Float64Array(D));
  const bias = new Float64Array(C), order = rows.map((_, i) => i), rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (let e = 0; e < epochs; e++) {
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    const lr = rate / (1 + e / 5);
    for (const i of order) {
      const f = feats[i].filter(k => W.has(k) && (!drop || rnd() > drop)), n = 1 / Math.sqrt(f.length || 1), y = classes.indexOf(rows[i][1]);
      const vs = vectors ? feats[i].filter(k => k[0] === '=' && Object.hasOwn(vectors, k.slice(1))).map(k => vectors[k.slice(1)]) : [], x = new Float64Array(D);
      for (const v of vs) for (let d = 0; d < D; d++) x[d] += v[d] * gain / Math.sqrt(vs.length);
      const z = classes.map((_, c) => { let s = bias[c]; for (const k of f) s += W.get(k)[c] * n; for (let d = 0; d < D; d++) s += V[c][d] * x[d]; return s; }), p = softmax(z);
      for (let c = 0; c < C; c++) {
        const g = p[c] - (c === y ? 1 : 0); bias[c] -= lr * g * 0.1;
        for (const k of f) { const w = W.get(k); w[c] -= lr * (g * n + decay * w[c]); }
        for (let d = 0; d < D; d++) V[c][d] -= lr * (g * x[d] * 0.1 + decay * V[c][d]);
      }
    }
  }
  const weights = Object.fromEntries([...W].map(([k, v]) => [k, [...v]]));
  for (const w in vectors || {}) weights['=' + w] = V.map(v => gain * v.reduce((s, a, d) => s + a * vectors[w][d], 0));
  return { classes, bias: [...bias], weights };
}
export function predict(m, text) {
  const all = features(text).filter(k => Object.hasOwn(m.weights, k)), a = all.filter(k => k[0] !== '='), b = all.filter(k => k[0] === '=');
  const sum = (f, c) => f.reduce((s, k) => s + m.weights[k][c], 0) / Math.sqrt(f.length || 1);
  const p = softmax(m.classes.map((_, c) => m.bias[c] + sum(a, c) + sum(b, c))), best = p.indexOf(Math.max(...p));
  const pull = w => (m.weights[stem(w)]?.[best] || 0) + (m.weights['=' + w]?.[best] || 0);
  const why = [...new Set(words(text))].filter(w => w.length > 3 && pull(w) > 0.4).sort((x, y) => pull(y) - pull(x)).slice(0, 3);
  return { label: m.classes[best], confidence: p[best], p: Object.fromEntries(m.classes.map((c, i) => [c, p[i]])), why };
}

/* ---------- Classify ---------- */
const NAMES = { Billing: 'billing payment payments invoice refund refunds finance accounts', Bug: 'bug bugs issue problem technical error fault broken', Sales: 'sales lead demo quote enquiry inquiry', Praise: 'praise compliment positive thanks happy', Idea: 'idea ideas feature suggestion request wish', Other: 'other else general misc none' };
const known = label => { const w = label.toLowerCase().split(/\W+/); return Object.keys(NAMES).find(k => w.some(x => NAMES[k].split(' ').includes(x))); };
export const parseExamples = (text, labels) => String(text || '').split('\n').map(l => l.split('=>')).filter(p => p.length === 2).map(([t, l]) => [t.trim(), labels.find(x => x.toLowerCase() === l.trim().toLowerCase())]).filter(r => r[0] && r[1]);

function classify(p) {
  const labels = list(p.labels); if (!labels.length) throw new Error('Add at least one label');
  const text = String(p.text ?? ''), ex = parseExamples(p.examples, labels), score = labels.map(() => 0), notes = [];
  const base = predict(MODEL, text), map = labels.map(known), all = map.every(Boolean) && new Set(map).size === map.length;
  if (all) { const t = map.reduce((s, k) => s + base.p[k], 0) || 1; map.forEach((k, i) => score[i] += base.p[k] / t); if (base.why.length) notes.push(`Words that pointed there: ${base.why.join(', ')}.`); }
  if (new Set(ex.map(r => r[1])).size > 1) {
    const own = predict(fit(ex, { epochs: 60 }), text), weight = all ? Math.min(2, ex.length / 10) : 1;
    labels.forEach((l, i) => score[i] += (own.p[l] || 0) * weight); notes.push(`Learned from ${ex.length} of your examples.`);
  } else if (!all) { // Unknown labels and nothing to learn from: look for the label's own words.
    const f = new Set(features(text)); labels.forEach((l, i) => score[i] += 0.1 + features(l).filter(k => k[0] !== '=' && f.has(k)).length);
    notes.push('These labels are new to the built-in model. Add examples to teach it.');
  }
  const total = score.reduce((a, b) => a + b, 0), i = score.indexOf(Math.max(...score)); if (score[i] / total < 0.5) notes.unshift('Not sure about this one.');
  return { label: labels[i], reason: notes.join(' ') || 'Closest overall match.', confidence: Math.round(score[i] / total * 100) / 100 };
}

/* ---------- Extract ---------- */
const first = (t, ...res) => { for (const r of res) { const m = t.match(r); if (m) return (m[1] ?? m[0]).trim().replace(/[.,;]$/, ''); } return ''; };
const MONTH = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*';
const DATE = new RegExp(`\\b(\\d{4}-\\d{2}-\\d{2}|\\d{1,2}[/.]\\d{1,2}[/.]\\d{2,4}|\\d{1,2}(?:st|nd|rd|th)? ${MONTH}(?: \\d{4})?|${MONTH} \\d{1,2}(?:st|nd|rd|th)?(?:,? \\d{4})?)\\b`, 'i');
const CAP = "([A-Z][\\w&'-]*(?: (?:(?:and|of|&) )?[A-Z][\\w&'-]*)*)"; // one or more capitalised words
export function extractField(name, t) {
  const k = name.toLowerCase();
  const said = first(t, new RegExp(`\\b${k.replace(/_/g, '[ _-]')}\\s*(?::|=|\\bis\\b)\\s*([^\\n,;]+?)(?=[.](?:\\s|$)|[\\n,;]|$)`, 'i'));
  if (/mail/.test(k)) return first(t, /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/);
  if (/phone|mobile|tel/.test(k)) return first(t, /\+?\d[\d ()-]{7,}\d/);
  if (/amount|total|budget|price|cost|value|sum/.test(k)) {
    const n = first(t, new RegExp(`(?:${k}|total|amount|budget|due|price|cost)[^\\d\\n]{0,25}?([\\d][\\d,]*(?:\\.\\d+)?)`, 'i'), /[$€£]\s?([\d][\d,]*(?:\.\d+)?)/, /\b(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+\.\d{2})\b/);
    return n.replace(/,/g, '');
  }
  if (/date|due|deadline|when|timing|start/.test(k)) return first(t, DATE, /\b(next (?:week|month|quarter|year|monday|tuesday|wednesday|thursday|friday)|tomorrow|today|this (?:week|month|quarter)|in \w+ (?:days|weeks|months)|asap)\b/i) || said;
  if (/number|ref|invoice|order|id$/.test(k)) return first(t, /\b(?:invoice|order|ref(?:erence)?|no|number|ticket)\b[.:# ]*(?:no\.? ?|number ?)?#?([A-Z]{0,4}-?\d[\w-]*)/i) || said;
  if (/seat|quantity|count|people|users/.test(k)) return first(t, /\b(\d+) (?:seats|people|users|licen[cs]es|units|staff)\b/i) || said;
  if (/company|supplier|vendor|organi[sz]ation|business/.test(k)) return first(t, new RegExp(`\\b(?:from|at|with|for|behalf of) ${CAP}`)) || said;
  if (/name|person|contact|customer/.test(k)) return first(t, /\b(?:[Mm]y name is|[Tt]his is|I am|I'm|[Hh]i,?|[Hh]ello,?) ([A-Z][a-z]+(?: [A-Z][a-z]+)?) (?:from|at|here)\b/, /\b(?:[Mm]y name is|[Tt]his is|I'm|I am) ([A-Z][a-z]+(?: [A-Z][a-z]+)?)/, /(?:[Rr]egards|[Tt]hanks|[Bb]est),?\s*\n\s*([A-Z][a-z]+)/) || said;
  return said;
}

/* ---------- Write ---------- */
const sentences = t => String(t).replace(/\s+/g, ' ').match(/[^.!?]+[.!?]*/g)?.map(s => s.trim()).filter(Boolean) || [];
/** Keep the sentences whose words matter most to the whole text, in their original order. */
export function summarise(t, words = 40) {
  const s = sentences(t), freq = {}; for (const x of s) for (const k of features(x)) if (k.length > 4 && k[0] !== '=') freq[k] = (freq[k] || 0) + 1;
  const rank = s.map((x, i) => [i, features(x).reduce((a, k) => a + (freq[k] || 0), 0) / Math.sqrt(x.split(' ').length) + (i ? 0 : 1)]).sort((a, b) => b[1] - a[1]);
  const keep = []; let n = 0; for (const [i] of rank) { const c = s[i].split(' ').length; if (!keep.length || n + c <= words) { keep.push(i); n += c; } }
  const out = keep.sort((a, b) => a - b).map(i => s[i]).join(' ').split(' '); return out.length > words * 1.5 ? out.slice(0, words).join(' ') + '…' : out.join(' ');
}
const REPLY = {
  Billing: 'Thank you for telling us about this. I have passed the details to our billing team, who will check the payment and reply within one working day. If you have an invoice or receipt number, please send it so we can find it faster.',
  Bug: 'Thank you for reporting this, and sorry for the trouble. I have passed it to our technical team. To help them find the cause, could you tell us which device and browser you use, and what you did just before it happened?',
  Sales: 'Thank you for your interest. I have passed your message to our sales team, who will be in touch to talk through what you need. If it helps, send us two or three times that suit you for a call.',
  Praise: 'Thank you, that is lovely to hear. I have shared it with the team.',
  Idea: 'Thank you for the suggestion. I have added it to the list our product team reviews. If you can tell us how you would use it, that helps them weigh it up.',
  Other: 'Thank you for your message. I have passed it to the right person, who will reply as soon as they can.',
};
function write(p) {
  const prompt = String(p.prompt ?? ''), cut = prompt.search(/\n\s*\n/) >= 0 ? prompt.search(/\n\s*\n/) : prompt.indexOf(': ') >= 0 ? prompt.indexOf(': ') + 1 : prompt.length;
  const ask = prompt.slice(0, cut), body = prompt.slice(cut).trim() || prompt, limit = +(ask.match(/(\d+)[- ]words?/i)?.[1] || 0), title = ask.match(/["“]([^"”]+)["”]/)?.[1];
  if (/sum(?:mar|\s*up)|gist|shorten|brief|tl;?dr/i.test(ask)) return { text: summarise(body, limit || 30) };
  if (/newsletter|blurb/i.test(ask)) return { text: `${title ? title + '. ' : ''}${summarise(body, limit || 50)} Read the full story for the details.` };
  if (/social|post|tweet/i.test(ask)) return { text: `${title ? title + ': ' : ''}${summarise(body, limit || 30)}` };
  const who = first(ask, /\bThank ([A-Z][a-z]+)/) || extractField('name', body), kind = /self-serve|enquiry|getting in touch/i.test(ask) ? 'Sales' : predict(MODEL, body).label;
  const text = /self-serve/i.test(ask) ? 'Thank you for getting in touch. Our self-serve plan is the quickest way to start, and you can set it up yourself today. Reply here if you get stuck.' : REPLY[kind];
  return { text: `Hi${who ? ' ' + who.split(' ')[0] : ''},\n\n${text}\n\nKind regards,\nThe team` };
}

export function think(type, p) {
  if (type === 'classify') return classify(p);
  if (type === 'extract') { const t = String(p.text ?? ''), names = fieldNames(p.fields); if (!names.length) throw new Error('Add at least one field name'); return Object.fromEntries(names.map(n => [n, extractField(n, t)])); }
  return write(p);
}

/* ---------- Draw a workflow from a description ---------- */
export function draft(text) {
  const t = text.toLowerCase(), nodes = [], edges = [], has = r => r.test(t);
  const add = (id, type, name, params, from, out = 'out') => { nodes.push({ id, type, name, params: { ...defaults(type), ...params } }); for (const f of [from].flat().filter(Boolean)) edges.push({ from: f, out, to: id }); return id; };
  const gap = t.match(/every (?:(\d+) )?(minute|min|hour|day|week)|\b(hourly|daily|weekly)\b/), site = text.match(/https?:\/\/[^\s,;)]+/)?.[0].replace(/\.$/, '');
  const unit = { minute: 1, min: 1, hour: 60, hourly: 60, day: 1440, daily: 1440, week: 10080, weekly: 10080 }, notify = has(/slack/) ? 'slack' : has(/e-?mail (?:me|us|the|a|my|our|finance|sales|support)|send .{0,20}e-?mail/) ? 'email' : null;
  let sample = { email: 'sam@example.com', message: 'I was charged twice this month. Can I get a refund?' }, tail, summary = '{{trigger.message}}';
  if (gap) { tail = add('start', 'schedule', 'On a timer', { minutes: String((+gap[1] || 1) * unit[gap[2] || gap[3]]) }); sample = {}; summary = 'Scheduled run at {{trigger.at}}'; } else tail = add('start', 'webhook', 'Message in');
  const alert = (from, out) => notify === 'email' ? add('alert', 'email', 'Send alert', { to: 'you@example.com', subject: 'Workflow alert', body: summary }, from, out) : add('alert', 'slack', 'Tell the team', { url: '', text: summary }, from, out);
  if (gap && (site || has(/\b(site|website|server|api|page)\b/))) {
    tail = add('call', 'http', 'Call the site', { url: site || 'https://example.com', onError: 'continue', retries: '1' }, tail);
    tail = add('check', 'if', 'Answered 200?', { left: '{{call.status}}', op: 'eq', right: '200' }, tail); summary = 'The site answered "{{call.status}}" {{call.error}}';
    add('row', 'save', 'Note it', { table: 'checks', pairs: 'status = {{call.status}}' }, tail, 'Yes'); alert(tail, 'No');
    return { name: 'Site check', sample, ...layout({ nodes, edges }) };
  }
  const kinds = [['Billing', /bill|refund|payment|charge/], ['Bug', /bug|broken|error|technical/], ['Sales', /sales|demo|quote|pricing/], ['Praise', /praise|compliment/], ['Idea', /idea|feature|suggest/]].filter(x => x[1].test(t)).map(x => x[0]);
  const over = t.match(/(?:over|above|more than|under|below|less than)\s*[$€£]?([\d,]+)/), money = over || has(/invoice|amount|budget|receipt/), ends = [];
  if (money && !(kinds.length > 1 && !over)) {
    const inv = has(/invoice|receipt/), what = inv ? 'total' : has(/budget/) ? 'budget' : 'amount';
    sample = inv ? { message: 'Invoice 2041 from Harbour Print. Total due 1,860.00 by 30 June.' } : { email: 'jo@example.com', message: 'Hi, Jo from Northwind here. We have a budget of 12,000 and want to start next month.' };
    tail = add('read', 'extract', 'Read details', { fields: inv ? 'supplier, number, total, due_date' : `name, company, ${what}, timing` }, tail);
    if (over) { const less = /under|below|less/.test(over[0]); tail = add('check', 'if', `${less ? 'Under' : 'Over'} ${over[1]}?`, { left: `{{read.${what}}}`, op: less ? 'lt' : 'gt', right: over[1].replace(/,/g, '') }, tail); ends.push(alert(tail, 'Yes'), [tail, 'No']); }
    summary = `New ${inv ? 'invoice' : 'enquiry'} for {{read.${what}}}`;
  } else if (kinds.length > 1 || has(/classif|categor|triage|\bsort\b|what .{0,15}about/)) {
    const ls = kinds.length > 1 ? kinds : ['Billing', 'Bug', 'Sales'];
    add('classify', 'classify', 'What is it?', { labels: [...ls, 'Other'].join(', ') }, tail); tail = add('route', 'switch', 'Pick a branch', { value: '{{classify.label}}', cases: ls.join(', ') }, 'classify'); summary = '{{classify.label}}: {{trigger.message}}';
    ls.forEach((l, i) => ends.push(i === 0 && has(/repl|answer|respond|draft/) ? add('draft', 'write', 'Draft reply', {}, tail, l) : add('tell' + (i + 1), notify === 'email' ? 'email' : 'slack', `Tell ${l.toLowerCase()}`, notify === 'email' ? { to: `${l.toLowerCase()}@example.com`, subject: `New ${l.toLowerCase()} message`, body: summary } : { url: '', text: summary }, tail, l)));
    ends.push([tail, 'Other']);
  } else {
    if (has(/repl|answer|respond|draft|write/)) { tail = add('write', 'write', 'Draft reply', {}, tail); summary = '{{write.text}}'; }
    else if (has(/summar|sum up|digest/)) { tail = add('write', 'write', 'Sum it up', { prompt: 'Sum up in 30 words: {{trigger.message}}' }, tail); summary = '{{write.text}}'; }
    if (notify) tail = alert(tail);
  }
  add('row', 'save', 'Save it', { table: 'inbox', pairs: gap ? 'at = {{trigger.at}}' : 'from = {{trigger.email}}\nmessage = {{trigger.message}}' }, ends.length ? ends.filter(x => typeof x === 'string') : tail);
  for (const e of ends) if (Array.isArray(e)) edges.push({ from: e[0], out: e[1], to: 'row' });
  return { name: text.trim().split(/\s+/).slice(0, 5).join(' ').replace(/[.,;:]$/, ''), sample, ...layout({ nodes, edges }) };
}

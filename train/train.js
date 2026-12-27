// Train the built-in classifier and write public/model.js. Run fetch-data.py first.
//   node train/train.js           compare settings on the tuning set
//   node train/train.js --final   train with the chosen settings, score the final test, write the model
import { readFileSync, writeFileSync } from 'node:fs';
import { fit, predict } from '../public/brain.js';
import { expand } from './written.js';
import { TUNE, FINAL } from './test-set.js';

const read = n => JSON.parse(readFileSync(new URL(`./data/${n}.json`, import.meta.url)));
const rows = [...read('public-train'), ...expand()], real = read('public-test'), vectors = read('vectors');
const CHOSEN = { epochs: 20, minCount: 3, drop: 0.6, gain: 0.6, decay: 1e-4 };
const hit = (m, set) => set.filter(([t, l]) => predict(m, t).label === l).length / set.length * 100;
function shrink(m) {
  for (const [k, w] of Object.entries(m.weights)) { const r = w.map(v => Math.round(v * 10) / 10); if (Math.max(...r.map(Math.abs)) < (k[0] === '=' ? 0.4 : 0.3)) delete m.weights[k]; else m.weights[k] = r; }
  m.bias = m.bias.map(v => Math.round(v * 1000) / 1000); return m;
}
const tally = {}; for (const [, l] of rows) tally[l] = (tally[l] || 0) + 1;
console.log(`${rows.length} training messages:`, JSON.stringify(tally));

if (!process.argv.includes('--final')) {
  const tries = [{ vectors: null, drop: 0 }, ...[0.4, 0.6].flatMap(drop => [0.3, 0.6].map(gain => ({ drop, gain })))];
  for (const o of tries) { const m = fit(rows, { ...CHOSEN, epochs: 10, vectors, ...o }); console.log(JSON.stringify({ ...o, ...(o.vectors === null && { vectors: 'none' }) }).padEnd(40), `tuning ${hit(m, TUNE).toFixed(1)}%  real ${hit(m, real).toFixed(1)}%`); }
  process.exit();
}
const t = Date.now(), m = shrink(fit(rows, { ...CHOSEN, vectors }));
console.log(`Trained in ${((Date.now() - t) / 1000).toFixed(1)} s, ${Object.keys(m.weights).length} weights kept. Tuning set ${hit(m, TUNE).toFixed(1)}%`);
function score(name, set) {
  const c = m.classes, grid = c.map(() => c.map(() => 0)), miss = [];
  for (const [text, want] of set) { const got = predict(m, text); grid[c.indexOf(want)][c.indexOf(got.label)]++; if (got.label !== want) miss.push(`   ${want} read as ${got.label}: ${text}`); }
  console.log(`\n${name}: ${set.length - miss.length}/${set.length} right (${((1 - miss.length / set.length) * 100).toFixed(1)}%)`);
  console.table(Object.fromEntries(c.map((a, i) => [a, Object.fromEntries(c.map((b, j) => [b, grid[i][j]]))]).filter((_, i) => grid[i].some(Boolean))));
  return miss;
}
score('Real messages held back from training', real);
console.log(score('Final hand-written test', FINAL).join('\n'));
writeFileSync(new URL('../public/model.js', import.meta.url), `// Made by train/train.js. Do not edit.\nexport default ${JSON.stringify(m).replace('"weights":{', '"weights":{\n').replace(/\],"/g, '],\n"')};\n`);

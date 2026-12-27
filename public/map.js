import { TYPES, outs, order, edgeKey } from './engine.js';

export const h = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const ICON = {
  play: 'M8 5l11 7-11 7z', hook: 'M12 3v9a4 4 0 1 0 4 4M9 6l3-3 3 3', clock: 'M12 4a8 8 0 1 0 .01 0M12 8v4l3 2',
  tag: 'M4 4h8l8 8-8 8-8-8zM8.5 8.5v.01', fields: 'M4 6h5M4 12h5M4 18h5M13 6h7M13 12h7M13 18h7', pen: 'M4 20l1-5L16 4l4 4L9 19zM13 7l4 4',
  fork: 'M4 12h6l5-6h5M10 12l5 6h5', switch: 'M4 12h16M8 12l5-7h7M8 12l5 7h7', pause: 'M9 5v14M15 5v14',
  braces: 'M9 4c-3 0-3 2-3 4s0 4-2 4c2 0 2 2 2 4s0 4 3 4M15 4c3 0 3 2 3 4s0 4 2 4c-2 0-2 2-2 4s0 4-3 4', table: 'M4 5h16v14H4zM4 10h16M10 10v9',
  globe: 'M12 4a8 8 0 1 0 .01 0M4 12h16M12 4c-5 5-5 11 0 16c5-5 5-11 0-16', chat: 'M4 5h16v11h-8l-4 4v-4H4z', mail: 'M4 6h16v12H4zM4 7l8 6 8-6',
};
export const icon = (type, size = 24) => `<svg class="ico" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICON[TYPES[type].icon]}"/></svg>`;

const portY = (n, i) => (i - (outs(n).length - 1) / 2) * 18;
export function path(a, b, lane) { // horizontal, 45 degrees, horizontal: the way transit maps are drawn
  const dx = b.x - a.x, dy = b.y - a.y;
  if (Number.isFinite(lane) && dx > 260) { // a line that passes other stops keeps to its own lane
    const u = Math.min(Math.abs(lane - a.y), dx / 3), v = Math.min(Math.abs(lane - b.y), dx / 3);
    return `M${a.x} ${a.y}L${a.x + 44} ${a.y}L${a.x + 44 + u} ${lane}L${b.x - 44 - v} ${lane}L${b.x - 44} ${b.y}L${b.x} ${b.y}`;
  }
  if (dx < 70) return `M${a.x} ${a.y}C${a.x + 90} ${a.y} ${b.x - 90} ${b.y} ${b.x} ${b.y}`;
  const d = Math.min(Math.abs(dy), dx - 60), m = a.x + dx / 2 + (dx > 260 ? dx / 2 - d / 2 - 40 : 0);
  return `M${a.x} ${a.y}L${m - d / 2} ${a.y}L${m + d / 2} ${b.y}L${b.x} ${b.y}`;
}
const cut = (s, n) => s.length > n ? s.slice(0, n - 1) + '…' : s;

/** SVG markup for a workflow. `state` = {steps:{id:status}, taken:Set, moving:Set} after or during a run. */
export function drawMap(wf, { selected, ports = false, state } = {}) {
  const at = Object.fromEntries(wf.nodes.map(n => [n.id, n])), line = {}, color = {};
  let next = 1;
  for (const n of order(wf) || wf.nodes) {
    line[n.id] ??= 0;
    const o = outs(n);
    o.forEach((out, i) => { for (const e of wf.edges) if (e.from === n.id && e.out === out) {
      color[edgeKey(e)] = o.length === 1 ? line[n.id] : (i === 0 ? next : next + i) % 5; line[e.to] ??= color[edgeKey(e)]; } });
    if (o.length > 1) next += o.length;
  }
  const edges = wf.edges.filter(e => at[e.from] && at[e.to]).map(e => {
    const k = edgeKey(e), d = path(at[e.from], at[e.to], e.lane), cls = !state ? '' : state.moving?.has(k) ? 'moving' : state.taken?.has(k) ? '' : 'off';
    return `<g class="edge ${cls}" data-edge="${h(k)}"><path class="hit" d="${d}"/><path class="under" d="${d}"/><path class="rail" pathLength="1" style="stroke:var(--l${color[k]})" d="${d}"/></g>`;
  }).join('');
  // Branch names sit on the last flat stretch before the next station.
  const signs = wf.edges.filter(e => e.out !== 'out' && at[e.from] && at[e.to]).map(e => {
    const a = at[e.from], b = at[e.to], long = b.x - a.x > 260, y0 = long ? (Number.isFinite(e.lane) ? e.lane : a.y) : b.y, x = long ? a.x + 50 + Math.min(Math.abs(y0 - a.y), (b.x - a.x) / 3) : b.x - 34, y = y0 - 12;
    return `<text class="sign" x="${x}" y="${y}" text-anchor="${long ? 'start' : 'end'}">${h(cut(e.out, 14))}</text>`;
  }).join('');
  const nodes = wf.nodes.map(n => {
    const s = state?.steps[n.id] || '';
    const p = !ports ? '' : outs(n).map((o, i, a) => `<g class="port" data-port="${h(o)}"><circle class="hit" cx="38" cy="${portY(n, i)}" r="${a.length > 1 ? 9 : 16}"/><circle cx="38" cy="${portY(n, i)}" r="6"/><title>Drag to connect${o === 'out' ? '' : ': ' + h(o)}</title></g>`).join('');
    return `<g class="node ${TYPES[n.type].group} ${s} ${selected === n.id ? 'sel' : ''}" data-node="${h(n.id)}" transform="translate(${n.x} ${n.y})" ${ports ? `tabindex="0" role="button" aria-label="${h(n.name)}, ${TYPES[n.type].label}"` : ''}>
<circle class="halo" r="34"/><circle class="stop" r="24"/><path class="glyph" transform="translate(-12 -12)" d="${ICON[TYPES[n.type].icon]}"/>
<text class="nm" y="44">${h(cut(n.name, 19))}</text><text class="ty" y="60">${s === 'error' ? 'Failed' : s === 'dry' ? 'Dry run' : TYPES[n.type].label}</text>${p}</g>`;
  }).join('');
  return edges + signs + nodes;
}
export function bounds(wf, pad = 90) {
  if (!wf.nodes.length) return { x: -200, y: -150, w: 400, h: 300 };
  const xs = wf.nodes.map(n => n.x), ys = [...wf.nodes.map(n => n.y), ...wf.edges.map(e => e.lane).filter(Number.isFinite)], x = Math.min(...xs) - pad, y = Math.min(...ys) - 50;
  return { x, y, w: Math.max(...xs) + pad - x, h: Math.max(...ys) + 76 - y };
}
export const still = (wf, label, state, pad) => { const b = bounds(wf, pad); return `<svg class="map" viewBox="${b.x} ${b.y} ${b.w} ${b.h}" role="img" aria-label="${h(label)}">${drawMap(wf, { state })}</svg>`; };

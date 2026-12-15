// Small hand-made SVG/HTML charts (no libraries: extension pages may not load scripts from the web).
const NS = 'http://www.w3.org/2000/svg';

function svgEl(name, attrs = {}, parent) {
  const node = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (parent) parent.append(node);
  return node;
}

function niceStep(span, ticks = 4) {
  const raw = span / ticks;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const f = raw / mag;
  const nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return nice * mag;
}

// Bar with a 4px rounded data end and a square base.
function barPath(x, yTop, w, h, roundTop, r = 4) {
  const rr = Math.max(0, Math.min(r, w / 2, h));
  if (roundTop) {
    return `M${x},${yTop + h}V${yTop + rr}A${rr},${rr} 0 0 1 ${x + rr},${yTop}H${x + w - rr}A${rr},${rr} 0 0 1 ${x + w},${yTop + rr}V${yTop + h}Z`;
  }
  return `M${x},${yTop}H${x + w}V${yTop + h}H${x}Z`;
}

function tooltipEl(host) {
  let tip = host.querySelector('.tip');
  if (!tip) {
    tip = document.createElement('div');
    tip.className = 'tip';
    tip.setAttribute('role', 'status');
    host.append(tip);
  }
  return tip;
}

function fillTip(tip, title, rows) {
  tip.textContent = '';
  const h = document.createElement('div');
  h.className = 'tip-title';
  h.textContent = title;
  tip.append(h);
  for (const r of rows) {
    const line = document.createElement('div');
    line.className = 'tip-row';
    const key = document.createElement('span');
    key.className = `tip-key ${r.keyClass || ''}`;
    if (r.color) key.style.background = r.color;
    const value = document.createElement('strong');
    value.textContent = r.value;
    const label = document.createElement('span');
    label.className = 'tip-label';
    label.textContent = r.label;
    line.append(key, value, label);
    tip.append(line);
  }
}

/**
 * Stacked columns per month (gross profit of each business) with the net result as a line.
 * rows: [{ label, title, values: { [seriesKey]: number }, net, tipRows: [...] }]
 * series: [{ key, label, color }]  (color is a CSS var expression)
 */
export function trendChart(host, rows, { series, axisFormat, netLabel }) {
  host.querySelectorAll('svg, .tip').forEach((n) => n.remove());
  if (!rows.length) return;
  const width = Math.max(320, host.clientWidth || 640);
  const height = 300;
  const m = { top: 18, right: 14, bottom: 34, left: 58 };
  const pw = width - m.left - m.right;
  const ph = height - m.top - m.bottom;

  const stacks = rows.map((r) => series.reduce((a, s) => a + Math.max(0, r.values[s.key] || 0), 0));
  const nets = rows.map((r) => r.net).filter((v) => v != null);
  let max = Math.max(0, ...stacks, ...nets);
  let min = Math.min(0, ...nets);
  if (max === min) max = min + 1000;
  const step = niceStep(max - min);
  max = Math.ceil(max / step) * step;
  min = Math.floor(min / step) * step;
  const y = (v) => m.top + ((max - v) / (max - min)) * ph;

  const svg = svgEl('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': 'กราฟกำไรรายเดือน' });
  const grid = svgEl('g', { class: 'grid' }, svg);
  for (let v = min; v <= max + step / 2; v += step) {
    const yy = Math.round(y(v)) + 0.5;
    svgEl('line', { x1: m.left, x2: width - m.right, y1: yy, y2: yy, class: Math.abs(v) < step / 1000 ? 'baseline' : 'gridline' }, grid);
    const t = svgEl('text', { x: m.left - 8, y: yy, class: 'tick', 'text-anchor': 'end', 'dominant-baseline': 'middle' }, grid);
    t.textContent = axisFormat(Math.abs(v) < step / 1000 ? 0 : v);
  }

  const band = pw / rows.length;
  const barW = Math.min(24, band * 0.56);
  const labelEvery = Math.max(1, Math.ceil(rows.length * 46 / pw));
  const bars = svgEl('g', {}, svg);
  const centers = [];

  rows.forEach((r, i) => {
    const cx = m.left + band * (i + 0.5);
    centers.push(cx);
    const parts = series.map((s) => ({ s, v: Math.max(0, r.values[s.key] || 0) })).filter((p) => p.v > 0);
    let acc = 0;
    parts.forEach((p, j) => {
      const yBottom = y(acc);
      const yTop = y(acc + p.v);
      acc += p.v;
      const isTop = j === parts.length - 1;
      const gap = isTop ? 0 : 2;
      const h = Math.max(0, yBottom - yTop - gap);
      if (h <= 0) return;
      svgEl('path', { d: barPath(cx - barW / 2, yTop + gap, barW, h, isTop), fill: p.s.color, class: 'bar' }, bars);
    });
    if (i % labelEvery === 0 || i === rows.length - 1) {
      const t = svgEl('text', { x: cx, y: height - m.bottom + 18, class: 'tick', 'text-anchor': 'middle' }, svg);
      t.textContent = r.label;
    }
  });

  const points = rows.map((r, i) => (r.net == null ? null : [centers[i], y(r.net)]));
  let d = '';
  points.forEach((p, i) => {
    if (!p) return;
    d += `${!d || !points[i - 1] ? 'M' : 'L'}${p[0]},${p[1]}`;
  });
  if (d) svgEl('path', { d, class: 'net-line' }, svg);
  points.forEach((p) => { if (p) svgEl('circle', { cx: p[0], cy: p[1], r: 4, class: 'net-dot' }, svg); });

  const tip = tooltipEl(host);
  const hover = svgEl('rect', { class: 'hover-band', y: m.top, height: ph, width: band, x: 0, opacity: 0 }, svg);
  svg.insertBefore(hover, bars);
  rows.forEach((r, i) => {
    const hit = svgEl('rect', { x: m.left + band * i, y: m.top, width: band, height: ph + m.bottom, fill: 'transparent', tabindex: 0, class: 'hit', 'aria-label': `${r.title}: ${netLabel} ${r.tipRows.find((x) => x.net)?.value || ''}` }, svg);
    const show = () => {
      hover.setAttribute('x', m.left + band * i);
      hover.setAttribute('opacity', 1);
      fillTip(tip, r.title, r.tipRows);
      tip.classList.add('on');
      const tw = tip.offsetWidth;
      let left = centers[i] + 14;
      if (left + tw > width) left = centers[i] - 14 - tw;
      tip.style.left = `${Math.max(0, left)}px`;
      tip.style.top = `${m.top}px`;
    };
    const hide = () => { hover.setAttribute('opacity', 0); tip.classList.remove('on'); };
    hit.addEventListener('pointerenter', show);
    hit.addEventListener('focus', show);
    hit.addEventListener('pointerleave', hide);
    hit.addEventListener('blur', hide);
  });
  host.prepend(svg);
}

// Ranked horizontal bars in one hue, largest first; the value sits at the bar's end.
export function rankedBars(host, items, { format, color }) {
  host.textContent = '';
  const list = items.filter((x) => x.value > 0).sort((a, b) => b.value - a.value);
  if (!list.length) {
    const p = document.createElement('p');
    p.className = 'empty';
    p.textContent = 'ไม่มีรายการในช่วงนี้';
    host.append(p);
    return;
  }
  const max = list[0].value;
  for (const item of list) {
    const row = document.createElement('div');
    row.className = 'rb-row';
    const name = document.createElement('span');
    name.className = 'rb-name';
    name.textContent = item.label;
    const track = document.createElement('div');
    track.className = 'rb-track';
    const bar = document.createElement('div');
    bar.className = 'rb-bar';
    bar.style.width = `${Math.max(1, (item.value / max) * 100)}%`;
    bar.style.background = color;
    bar.title = `${item.label}: ${format(item.value)}`;
    track.append(bar);
    const value = document.createElement('span');
    value.className = 'rb-value';
    value.textContent = format(item.value);
    row.append(name, track, value);
    host.append(row);
  }
}

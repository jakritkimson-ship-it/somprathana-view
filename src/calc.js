// Dates, ranges and the money arithmetic. Pure functions, no browser APIs.
// Dates are local calendar days written 'YYYY-MM-DD'.

const DAY = 86400000;

export function ymd(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function toUtc(s) {
  const [y, m, d] = s.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function fromUtc(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

export function addDays(s, n) {
  return fromUtc(toUtc(s) + n * DAY);
}

export function daysInclusive(a, b) {
  return Math.round((toUtc(b) - toUtc(a)) / DAY) + 1;
}

export function daysInMonth(key) {
  const [y, m] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function monthKey(s) {
  return s.slice(0, 7);
}

export function monthStart(key) {
  return `${key}-01`;
}

export function monthEnd(key) {
  return `${key}-${String(daysInMonth(key)).padStart(2, '0')}`;
}

export function shiftMonth(key, n) {
  const [y, m] = key.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}

export function presetRange(preset, today) {
  const month = monthKey(today);
  switch (preset) {
    case 'today': return { start: today, end: today };
    case 'yesterday': { const y = addDays(today, -1); return { start: y, end: y }; }
    case 'last7': return { start: addDays(today, -6), end: today };
    case 'thisMonth': return { start: monthStart(month), end: today };
    case 'lastMonth': { const k = shiftMonth(month, -1); return { start: monthStart(k), end: monthEnd(k) }; }
    case 'thisYear': return { start: `${today.slice(0, 4)}-01-01`, end: today };
    default: throw new Error(`unknown preset ${preset}`);
  }
}

// One piece per calendar month, because Tamto's profit report only takes up to a month at a time.
export function splitByMonth(start, end) {
  if (start > end) return [];
  const segs = [];
  let key = monthKey(start);
  while (monthStart(key) <= end) {
    const s = start > monthStart(key) ? start : monthStart(key);
    const e = end < monthEnd(key) ? end : monthEnd(key);
    segs.push({ key, start: s, end: e, full: s === monthStart(key) && e === monthEnd(key) });
    key = shiftMonth(key, 1);
  }
  return segs;
}

// A whole month that is already over will not change, so it can be kept.
export function isClosedMonth(seg, today) {
  return seg.full && seg.end < today;
}

export function lastMonths(today, count) {
  const current = monthKey(today);
  const segs = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const key = shiftMonth(current, -i);
    const end = monthEnd(key) < today ? monthEnd(key) : today;
    segs.push({ key, start: monthStart(key), end, full: end === monthEnd(key) });
  }
  return segs;
}

// ---------- money ----------

export const BUSINESSES = ['carcare', 'tro', 'shared'];

// Money a ตรอ. collects for someone else: vehicle tax and its fine go to the
// Department of Land Transport, พ.ร.บ. and insurance premiums go to the insurers.
export const PASS_THROUGH = ['ภาษีประจำปี', 'ค่าปรับภาษี', 'พ.ร.บ.', 'ประกันภัย'];

export function ownIncomeEstimate(services) {
  let own = 0;
  for (const [name, value] of Object.entries(services || {})) {
    if (!PASS_THROUGH.includes(name)) own += value;
  }
  return own;
}

// Monthly expenses are spread over the days of the month the range covers.
export function proratedExpenses(expensesByMonth, start, end) {
  const out = { carcare: 0, tro: 0, shared: 0 };
  for (const seg of splitByMonth(start, end)) {
    const share = daysInclusive(seg.start, seg.end) / daysInMonth(seg.key);
    for (const item of expensesByMonth[seg.key] || []) {
      const biz = BUSINESSES.includes(item.biz) ? item.biz : 'shared';
      out[biz] += (Number(item.amount) || 0) * share;
    }
  }
  return out;
}

export function partsCost(f6, settings) {
  if (settings.partsCostMode === 'percent') return f6.sales * (Number(settings.partsCostPercent) || 0) / 100;
  return f6.cost;
}

// Tamto segment -> money in and own income per branch.
export function tamtoBranchFigures(seg, branchNames) {
  const rows = [];
  for (const b of seg.branches) {
    const active = b.id === seg.activeBranch || (seg.branches.length === 1 && seg.margin);
    const own = active && seg.margin ? seg.margin.total : ownIncomeEstimate(b.services);
    rows.push({
      id: b.id,
      name: branchNames[b.id] || b.name || `สาขา ${b.id}`,
      gross: b.total,
      own,
      estimated: !(active && seg.margin),
    });
  }
  return rows;
}

function addInto(target, source) {
  for (const [k, v] of Object.entries(source)) target[k] = (target[k] || 0) + v;
}

// Adds up the month pieces of one range into the figures the dashboard shows.
// f6Segs / tamtoSegs are null when that system could not be read.
export function summarize({ f6Segs, tamtoSegs, settings, expensesByMonth, start, end, branchNames = {} }) {
  const result = { start, end, carcare: null, tro: null, branches: [], services: {}, activeBranchName: null };

  if (f6Segs) {
    const f6 = { sales: 0, cost: 0, gross: 0, bills: 0 };
    for (const s of f6Segs) addInto(f6, s);
    const cost = partsCost(f6, settings);
    result.carcare = {
      sales: f6.sales,
      cost,
      gross: f6.sales - cost,
      recordedCost: f6.cost,
      bills: f6.bills,
      costRatio: f6.sales > 0 ? f6.cost / f6.sales : null,
    };
  }

  if (tamtoSegs) {
    const byBranch = new Map();
    let outcome = 0;
    for (const s of tamtoSegs) {
      outcome += s.outcome || 0;
      for (const row of tamtoBranchFigures(s, branchNames)) {
        const acc = byBranch.get(row.id) || { id: row.id, name: row.name, gross: 0, own: 0, estimated: false };
        acc.gross += row.gross;
        acc.own += row.own;
        acc.estimated = acc.estimated || (row.estimated && row.gross > 0);
        byBranch.set(row.id, acc);
      }
      if (s.margin) {
        addInto(result.services, s.margin.services);
        result.activeBranchName = branchNames[s.activeBranch] || result.activeBranchName;
      }
    }
    result.branches = [...byBranch.values()].filter((b) => b.gross !== 0 || b.own !== 0);
    const gross = result.branches.reduce((a, b) => a + b.gross, 0);
    const own = result.branches.reduce((a, b) => a + b.own, 0);
    result.tro = { sales: gross, cost: gross - own, gross: own, recordedExpenses: outcome, estimated: result.branches.some((b) => b.estimated) };
  }

  const exp = proratedExpenses(expensesByMonth, start, end);
  if (result.tro) exp.tro += result.tro.recordedExpenses;
  result.expenses = exp;

  const parts = [result.carcare, result.tro].filter(Boolean);
  const sales = parts.reduce((a, p) => a + p.sales, 0);
  const cost = parts.reduce((a, p) => a + p.cost, 0);
  const gross = sales - cost;
  // A business whose system could not be read is left out entirely, its own expenses too,
  // so a missing login does not show up as a loss.
  const expenses = (f6Segs ? exp.carcare : 0) + (tamtoSegs ? exp.tro : 0) + exp.shared;
  result.total = { sales, cost, gross, expenses, net: gross - expenses };
  result.missing = { f6: !f6Segs, tamto: !tamtoSegs };
  return result;
}

// ---------- matching cars between the two systems ----------

const PROVINCES = {
  กระบี่: 'กบ', กรุงเทพมหานคร: 'กท', กาญจนบุรี: 'กจ', กาฬสินธุ์: 'กส', กำแพงเพชร: 'กพ', ขอนแก่น: 'ขก',
  จันทบุรี: 'จบ', ฉะเชิงเทรา: 'ฉช', ชลบุรี: 'ชบ', ชัยนาท: 'ชน', ชัยภูมิ: 'ชย', ชุมพร: 'ชพ', เชียงราย: 'ชร',
  เชียงใหม่: 'ชม', ตรัง: 'ตง', ตราด: 'ตร', ตาก: 'ตก', นครนายก: 'นย', นครปฐม: 'นฐ', นครพนม: 'นพ',
  นครราชสีมา: 'นม', นครศรีธรรมราช: 'นศ', นครสวรรค์: 'นว', นนทบุรี: 'นบ', นราธิวาส: 'นธ', น่าน: 'นน',
  บึงกาฬ: 'บก', บุรีรัมย์: 'บร', ปทุมธานี: 'ปท', ประจวบคีรีขันธ์: 'ปข', ปราจีนบุรี: 'ปจ', ปัตตานี: 'ปน',
  พระนครศรีอยุธยา: 'อย', พะเยา: 'พย', พังงา: 'พง', พัทลุง: 'พท', พิจิตร: 'พจ', พิษณุโลก: 'พล',
  เพชรบุรี: 'พบ', เพชรบูรณ์: 'พช', แพร่: 'พร', ภูเก็ต: 'ภก', มหาสารคาม: 'มค', มุกดาหาร: 'มห',
  แม่ฮ่องสอน: 'มส', ยโสธร: 'ยส', ยะลา: 'ยล', ร้อยเอ็ด: 'รอ', ระนอง: 'รน', ระยอง: 'รย', ราชบุรี: 'รบ',
  ลพบุรี: 'ลบ', ลำปาง: 'ลป', ลำพูน: 'ลพ', เลย: 'ลย', ศรีสะเกษ: 'ศก', สกลนคร: 'สน', สงขลา: 'สข',
  สตูล: 'สต', สมุทรปราการ: 'สป', สมุทรสงคราม: 'สส', สมุทรสาคร: 'สค', สระแก้ว: 'สก', สระบุรี: 'สบ',
  สิงห์บุรี: 'สห', สุโขทัย: 'สท', สุพรรณบุรี: 'สพ', สุราษฎร์ธานี: 'สฎ', สุรินทร์: 'สร', หนองคาย: 'นค',
  หนองบัวลำภู: 'นภ', อ่างทอง: 'อท', อำนาจเจริญ: 'อจ', อุดรธานี: 'อด', อุตรดิตถ์: 'อต', อุทัยธานี: 'อน',
  อุบลราชธานี: 'อบ',
};
const ABBREVIATIONS = new Set(Object.values(PROVINCES));

function provinceCode(text) {
  const t = text.replace(/\s+/g, '');
  if (!t) return null;
  if (t === 'กทม' || t === 'กทม.') return 'กท';
  if (ABBREVIATIONS.has(t)) return t;
  return PROVINCES[t] || null;
}

// "บบ2513 หนองคาย" (F6) and "บบ-2513 นค" (Tamto) are the same car.
export function normalizePlate(text) {
  const parts = String(text || '').trim().split(/\s+/);
  const key = (parts[0] || '').replace(/[^0-9ก-ฮ]/g, '');
  return { key, province: provinceCode(parts.slice(1).join(' ')) };
}

export function matchCars(f6Orders, tamtoBills) {
  const tamtoByKey = new Map();
  for (const b of tamtoBills) {
    const p = normalizePlate(b.plate);
    if (!p.key) continue;
    if (!tamtoByKey.has(p.key)) tamtoByKey.set(p.key, []);
    tamtoByKey.get(p.key).push({ ...b, province: p.province });
  }

  const cars = new Map();
  for (const o of f6Orders) {
    const p = normalizePlate(o.plate);
    if (!p.key) continue;
    const id = `${p.key}|${p.province || ''}`;
    const car = cars.get(id) || { plate: o.plate, key: p.key, province: p.province, name: o.name, f6Total: 0, f6Count: 0, f6Dates: [], tamtoTotal: 0, tamtoCount: 0, tamtoDates: [], tamtoName: '' };
    car.f6Total += o.amount;
    car.f6Count += 1;
    car.f6Dates.push(o.date);
    cars.set(id, car);
  }

  const both = [];
  for (const car of cars.values()) {
    const candidates = (tamtoByKey.get(car.key) || []).filter(
      (b) => !car.province || !b.province || b.province === car.province,
    );
    if (!candidates.length) continue;
    for (const b of candidates) {
      car.tamtoTotal += b.net;
      car.tamtoCount += 1;
      car.tamtoDates.push(b.date);
      car.tamtoName = car.tamtoName || b.name;
    }
    both.push(car);
  }
  both.sort((a, b) => (b.f6Total + b.tamtoTotal) - (a.f6Total + a.tamtoTotal));
  return { carcareCars: cars.size, both };
}

// ---------- Finance app: closing balances ----------

// Total of the chosen accounts at the last close on or before `date`.
// An account keeps its last entered value; one never entered is left out.
// ids null means every account.
export function financeBalance(fin, ids, date) {
  const carry = {};
  let last = '';
  for (const d of fin?.days || []) {
    if (d.date > date) break;
    Object.assign(carry, d.bal);
    last = d.date;
  }
  let total = 0;
  for (const a of fin?.accounts || []) {
    if (ids && !ids.includes(a.id)) continue;
    if (carry[a.id] !== undefined) total += carry[a.id];
  }
  return { total: Math.round(total * 100) / 100, date: last };
}

// Money at the end of a range and how much it moved since the close before the range.
// With no close before the range, it is measured from the first close inside it.
export function financeChange(fin, ids, start, end) {
  const atEnd = financeBalance(fin, ids, end);
  if (!atEnd.date) return null;
  let base = financeBalance(fin, ids, addDays(start, -1));
  const fromFirstClose = !base.date;
  if (fromFirstClose) base = financeBalance(fin, ids, fin.days.find((d) => d.date >= start).date);
  return {
    endBalance: atEnd.total,
    change: Math.round((atEnd.total - base.total) * 100) / 100,
    baseDate: base.date,
    lastDate: atEnd.date,
    fromFirstClose,
    inRange: atEnd.date >= start, // false = no close inside the range yet (e.g. today not closed)
  };
}

// The days a financeChange result actually covers inside [start, end], so profit can be
// compared over the same days. same = it covers the whole range. null = no day to compare.
export function financeCompareRange(change, start, end) {
  if (!change) return null;
  const from = change.fromFirstClose ? addDays(change.baseDate, 1) : start;
  const to = change.lastDate < end ? change.lastDate : end;
  if (from > to) return null;
  return { start: from, end: to, same: from === start && to === end };
}

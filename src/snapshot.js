// The summary that leaves the shop: the month pieces the page needs, ready to be encrypted and published,
// and the other side of it: a data source for the page outside that answers from such a summary.
// No customer names, plates or bills are ever part of it. Pure functions, no browser APIs.
import * as C from './calc.js';

export const SNAPSHOT_VERSION = 1;
export const PRESETS = ['today', 'yesterday', 'last7', 'thisMonth', 'lastMonth', 'thisYear'];
const TREND_MONTHS = 12;

export function pieceKey(kind, seg) {
  return `${kind}:${seg.start}:${seg.end}`;
}

// Every date piece the page outside can ask for: the six ranges and the 12-month trend.
export function snapshotSegments(today) {
  const seen = new Map();
  const add = (seg) => {
    const id = `${seg.start}:${seg.end}`;
    if (!seen.has(id)) seen.set(id, seg);
  };
  for (const preset of PRESETS) {
    const r = C.presetRange(preset, today);
    C.splitByMonth(r.start, r.end).forEach(add);
  }
  C.lastMonths(today, TREND_MONTHS).forEach(add);
  return [...seen.values()];
}

// First month whose expenses and closes the page outside can still show.
function firstMonth(today) {
  return C.shiftMonth(C.monthKey(today), -(TREND_MONTHS + 1));
}

// The shop's accounts only, and closes from `cutoff` on. Older closes are folded into one carried day,
// so every balance on or after the cutoff comes out exactly as it does from the full data.
export function trimFinance(fin, excluded, cutoff) {
  if (!fin) return null;
  const skip = new Set(excluded || []);
  const accounts = fin.accounts.filter((a) => !skip.has(a.id)).map((a) => ({ id: a.id, name: a.name, kind: a.kind }));
  const keep = new Set(accounts.map((a) => a.id));
  const own = (bal) => Object.fromEntries(Object.entries(bal).filter(([id]) => keep.has(id)));
  const days = [];
  const carry = {};
  let carried = '';
  for (const d of fin.days) {
    if (d.date < cutoff) {
      Object.assign(carry, own(d.bal));
      carried = d.date;
    } else {
      days.push({ date: d.date, bal: own(d.bal) });
    }
  }
  if (carried) days.unshift({ date: carried, bal: carry });
  return { accounts, days };
}

export function buildSnapshot({ today, generatedAt, intervalMin, pieces, sources, settings, expenses, branchNames, finance }) {
  const from = firstMonth(today);
  return {
    v: SNAPSHOT_VERSION,
    generatedAt,
    today,
    intervalMin,
    sources,
    pieces,
    settings: { partsCostMode: settings.partsCostMode, partsCostPercent: settings.partsCostPercent },
    expenses: Object.fromEntries(Object.entries(expenses || {}).filter(([month]) => month >= from)),
    branchNames: branchNames || {},
    finance: trimFinance(finance, settings.financeExcluded, C.monthStart(from)),
  };
}

function sourceError(site, source) {
  const login = source?.state === 'login';
  const err = new Error(login ? 'ร้านยังไม่ได้เข้าสู่ระบบ' : source?.message || 'ร้านยังไม่ได้ส่งข้อมูลของช่วงนี้');
  err.kind = login ? 'login' : 'source';
  err.site = site;
  return err;
}

// What dashboard.js needs from a data source (see shop.js for the one used in the shop),
// answered from a snapshot. `reload` fetches a newer snapshot when the page asks for fresh data.
export function snapshotProvider(first, { reload = null } = {}) {
  let snap = first;
  const piece = async (kind, site, seg) => {
    const hit = snap.pieces[pieceKey(kind, seg)];
    if (hit === undefined || hit === null) throw sourceError(site, snap.sources?.[site]);
    return hit;
  };
  const provider = {
    remote: null,
    branchNames: {},
    today: () => snap.today,
    init: async () => {},
    settings: async () => ({ ...snap.settings, financeExcluded: [] }), // personal accounts never left the shop
    expenses: async () => snap.expenses,
    onChange: () => {},
    newLoader: () => ({
      f6: (seg) => piece('f6', 'f6', seg),
      tamto: (seg) => piece('tamto', 'tamto', seg),
      close: async () => {},
    }),
    forget: async () => {
      if (reload) use(await reload());
    },
    finance: async () => {
      if (snap.sources?.finance?.state === 'error') throw sourceError('finance', snap.sources.finance);
      return snap.finance;
    },
    openSite: async () => {},
    hasOpenTab: async () => false,
  };
  function use(next) {
    snap = next;
    provider.remote = { generatedAt: snap.generatedAt, sources: snap.sources || {}, intervalMin: snap.intervalMin };
    provider.branchNames = snap.branchNames || {};
  }
  use(first);
  return provider;
}

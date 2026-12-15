import * as C from './calc.js';
import * as F from './format.js';
import { trendChart, rankedBars } from './charts.js';

// Where the data comes from: the shop's own systems (shop.js) or a published snapshot (view.js).
// P.remote is null in the shop. Outside it is { generatedAt, sources, intervalMin } of the snapshot,
// and "today" is the day the snapshot was made.
let P = null;

const $ = (id) => document.getElementById(id);
const today = () => P.today();

// Element helper: text always goes in as text, never as HTML (names come from the systems and the finance app).
function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'style') node.style.cssText = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

const state = {
  preset: 'thisMonth',
  start: null,
  end: null,
  settings: { partsCostMode: 'f6', partsCostPercent: 40, financeExcluded: [] },
  expenses: {},
  input: null,          // { start, end, f6Segs, tamtoSegs } for the chosen range
  trend: new Map(),     // month key -> { seg, f6, tamto }
  status: { f6: { state: 'idle' }, tamto: { state: 'idle' }, finance: { state: 'idle' } },
  publish: null,        // in the shop: how publishing for viewing outside is going (null = switched off)
  finance: undefined,   // finance app data; null = never used in this browser; undefined = not read yet
  financeLoading: null,
  loadId: 0,
  updatedAt: null,
  showTrendTable: false,
};

// ---------------- loading ----------------

function setStatus(site, settled) {
  if (settled === 'busy') state.status[site] = { state: 'busy' };
  else if (settled.status === 'fulfilled') state.status[site] = { state: 'ok' };
  else {
    const err = settled.reason || {};
    state.status[site] = err.kind === 'login'
      ? { state: 'login' }
      : { state: 'error', message: err.message || String(err) };
    if (err.kind !== 'login' && err.kind !== 'source') console.error(err);
  }
  renderStatus();
}

function progress(text) {
  $('progress').textContent = text;
}

async function inOrder(items, fn, onStep) {
  const out = [];
  for (let i = 0; i < items.length; i += 1) {
    out.push(await fn(items[i]));
    if (onStep) onStep(i + 1);
  }
  return out;
}

// The finance app's data does not depend on the range, so it is read once per visit,
// again on "ดึงข้อมูลใหม่", and when coming back to this tab while the app is open.
function loadFinance({ fresh = false } = {}) {
  if (state.financeLoading) return state.financeLoading;
  if (!fresh && state.finance !== undefined) return Promise.resolve();
  state.status.finance = { state: 'busy' };
  renderStatus();
  state.financeLoading = P.finance()
    .then((data) => {
      state.finance = data;
      state.status.finance = { state: data && data.days.length ? 'ok' : 'empty' };
    }, (err) => {
      state.status.finance = { state: 'error', message: err.message || String(err) };
      if (err.kind !== 'source') console.error(err);
    })
    .finally(() => {
      state.financeLoading = null;
      renderStatus();
      renderCash();
      renderTrend();
    });
  return state.financeLoading;
}

async function loadAll({ fresh = false } = {}) {
  const id = ++state.loadId;
  if (fresh) {
    await P.forget();
    if (id !== state.loadId) return;
    if (state.preset !== 'custom') {
      // The day may have changed since the page was opened (or since the last snapshot).
      const r = C.presetRange(state.preset, today());
      if (r.start !== state.start || r.end !== state.end) setRange(state.preset);
    }
  }
  loadFinance({ fresh });
  const { start, end } = state;
  const segs = C.splitByMonth(start, end);
  $('main').classList.add('loading');
  setStatus('f6', 'busy');
  setStatus('tamto', 'busy');
  progress('กำลังดึงข้อมูล…');
  const loader = P.newLoader();
  try {
    const [f6, tamto] = await Promise.allSettled([
      Promise.all(segs.map((s) => loader.f6(s))),
      inOrder(segs, (s) => loader.tamto(s), (n) => segs.length > 1 && id === state.loadId && progress(`แต้มต่อ ${n}/${segs.length} เดือน`)),
    ]);
    if (id !== state.loadId) return;
    setStatus('f6', f6);
    setStatus('tamto', tamto);
    state.input = {
      start,
      end,
      f6Segs: f6.status === 'fulfilled' ? f6.value : null,
      tamtoSegs: tamto.status === 'fulfilled' ? tamto.value : null,
    };
    state.updatedAt = P.remote ? new Date(P.remote.generatedAt) : new Date();
    renderSummary();
    $('main').classList.remove('loading');
    await loadTrend(loader, id, f6.status === 'fulfilled', tamto.status === 'fulfilled');
  } finally {
    await loader.close();
    if (id === state.loadId) {
      $('main').classList.remove('loading');
      progress('');
    }
  }
}

async function loadTrend(loader, id, f6ok, tamtoOk) {
  const segs = C.lastMonths(today(), 12);
  let done = 0;
  for (const seg of [...segs].reverse()) {
    if (id !== state.loadId) return;
    const [f6, tamto] = await Promise.allSettled([
      f6ok ? loader.f6(seg) : Promise.resolve(null),
      tamtoOk ? loader.tamto(seg) : Promise.resolve(null),
    ]);
    if (id !== state.loadId) return;
    state.trend.set(seg.key, {
      seg,
      f6: f6.status === 'fulfilled' ? f6.value : null,
      tamto: tamto.status === 'fulfilled' ? tamto.value : null,
      failed: f6.status === 'rejected' || tamto.status === 'rejected',
    });
    done += 1;
    progress(`ข้อมูลย้อนหลัง ${done}/12 เดือน`);
    renderTrend();
  }
}

// ---------------- rendering ----------------

const SITE_NAME = { f6: 'F6 คาร์แคร์', tamto: 'แต้มต่อ ตรอ.', finance: 'แอปการเงิน' };

// How old the snapshot is, and when that is too old to trust as "now".
function remoteAge() {
  const made = new Date(P.remote.generatedAt);
  const minutes = (Date.now() - made.getTime()) / 60000;
  return { made, minutes, old: minutes > Math.max(120, (P.remote.intervalMin || 30) * 3) };
}

function clock(d) {
  return `${F.thDate(C.ymd(d))} ${F.thTime(d)} น.`;
}

// Outside the shop nobody can log in from here, so the chips only say what the shop's computer managed to read.
function renderRemoteStatus(box) {
  const chip = (cls, text) => box.append(h('span', { class: `chip ${cls}` }, h('span', { class: 'dot', 'aria-hidden': 'true' }), h('span', {}, text)));
  const age = remoteAge();
  chip(age.old ? 'error' : 'ok', `ร้านส่งข้อมูลล่าสุด ${clock(age.made)}`);
  for (const site of ['f6', 'tamto', 'finance']) {
    const src = P.remote.sources?.[site] || { state: 'error', message: 'ไม่มีข้อมูล' };
    const name = SITE_NAME[site];
    if (site === 'finance') {
      if (src.state === 'ok' && state.finance?.days.length) chip('ok', `${name}: ปิดยอดล่าสุด ${F.thDate(state.finance.days.at(-1).date)}`);
      else if (src.state === 'error') chip('error', `${name}: ร้านอ่านข้อมูลไม่ได้`);
      else chip('empty', `${name}: ยังไม่มียอดปิด`);
    } else if (src.state === 'ok') chip('ok', `${name}: มีข้อมูล`);
    else if (src.state === 'stale') chip('login', `${name}: ข้อมูลถึง ${F.thTime(new Date(src.at))} น. (ตอนนี้ร้านหลุดจากระบบ)`);
    else if (src.state === 'login') chip('login', `${name}: ร้านยังไม่ได้เข้าสู่ระบบ`);
    else chip('error', `${name}: ร้านอ่านข้อมูลไม่ได้${src.message ? ` (${src.message})` : ''}`);
  }
}

function renderStatus() {
  const box = $('status');
  box.textContent = '';
  if (P.remote) {
    renderRemoteStatus(box);
    return;
  }
  for (const site of ['f6', 'tamto', 'finance']) {
    const s = state.status[site];
    const name = SITE_NAME[site];
    let text = 'รอเชื่อมต่อ';
    let action = null;
    if (s.state === 'busy') text = site === 'finance' ? 'กำลังอ่านยอด…' : 'กำลังดึงข้อมูล…';
    if (s.state === 'ok') text = site === 'finance' ? `ปิดยอดล่าสุด ${F.thDate(state.finance.days.at(-1).date)}` : 'เชื่อมต่อแล้ว';
    if (s.state === 'empty') {
      text = 'ยังไม่มียอดปิดในเครื่องนี้';
      action = h('button', { class: 'btn', type: 'button', onclick: () => P.openSite('finance') }, 'เปิดแอปการเงิน');
    }
    if (s.state === 'login') {
      text = 'ยังไม่ได้เข้าสู่ระบบ';
      action = h('button', { class: 'btn', type: 'button', onclick: () => P.openSite(site) }, 'เปิดหน้าเข้าสู่ระบบ');
    }
    if (s.state === 'error') {
      text = `อ่านข้อมูลไม่ได้: ${s.message}`;
      action = h('button', { class: 'btn', type: 'button', onclick: () => (site === 'finance' ? loadFinance({ fresh: true }) : loadAll({ fresh: true })) }, 'ลองใหม่');
    }
    box.append(h('span', { class: `chip ${s.state}` }, h('span', { class: 'dot', 'aria-hidden': 'true' }), h('span', {}, `${name}: ${text}`), action));
  }
  const pub = state.publish;
  if (pub) {
    const st = pub.status;
    const link = (text, href) => h('a', { class: 'btn', href, target: '_blank', rel: 'noopener' }, text);
    let cls = 'empty';
    let text = 'ยังตั้งค่าไม่ครบ';
    let action = link('ตั้งค่า', 'settings.html#remote');
    if (pub.ready && st && !st.ok) {
      cls = 'error';
      text = `ส่งไม่ได้: ${st.message}`;
    } else if (pub.ready) {
      cls = st?.published ? 'sent' : 'empty';
      text = st?.published ? `ส่งล่าสุด ${clock(new Date(st.at))}` : 'รอรอบแรก';
      action = pub.url ? link('เปิด', pub.url) : null;
    }
    box.append(h('span', { class: `chip ${cls}` }, h('span', { class: 'dot', 'aria-hidden': 'true' }), h('span', {}, `ดูนอกร้าน: ${text}`), action));
  }
}

function summary() {
  if (!state.input) return null;
  return C.summarize({ ...state.input, settings: state.settings, expensesByMonth: state.expenses, branchNames: P.branchNames });
}

function settingsLink(text, hash) {
  if (P.remote) return null; // settings live in the shop's browser
  return h('a', { class: 'btn', href: `settings.html${hash || ''}`, target: '_blank', rel: 'noopener' }, text);
}

function renderNotices(s) {
  const box = $('notices');
  box.textContent = '';
  const add = (level, text, action) => box.append(h('div', { class: `notice ${level}`, role: 'note' },
    h('span', { class: 'icon', 'aria-hidden': 'true' }, level === 'critical' ? '!' : '⚠'), h('span', {}, text), action));

  if (P.remote) {
    const age = remoteAge();
    if (age.old) add('critical', `ตัวเลขนี้เป็นของ ${clock(age.made)} หลังจากนั้นคอมที่ร้านยังไม่ได้ส่งข้อมูลใหม่ (คอมหรือ Chrome ที่ร้านอาจปิดอยู่) "วันนี้" ในหน้านี้จึงหมายถึง ${F.thDate(today())}`);
    for (const site of ['f6', 'tamto']) {
      const src = P.remote.sources?.[site];
      if (src?.state === 'stale') add('warning', `${SITE_NAME[site]}: ตัวเลขถึง ${F.thTime(new Date(src.at))} น. เพราะหลังจากนั้นร้านหลุดจากระบบ ต้องเข้าสู่ระบบที่คอมในร้านอีกครั้ง`);
    }
  }
  if (s.missing.f6 && s.missing.tamto) add('critical', P.remote ? 'คอมที่ร้านยังอ่านข้อมูลจากทั้งสองระบบไม่ได้ ต้องเข้าสู่ระบบ F6 และแต้มต่อที่คอมในร้านก่อน' : 'ยังอ่านข้อมูลจากทั้งสองระบบไม่ได้ ดูสถานะด้านบนแล้วเข้าสู่ระบบก่อน');
  else if (s.missing.f6) add('critical', 'ยังไม่มีข้อมูลจาก F6 ตัวเลขด้านล่างจึงมีแค่ของ ตรอ.');
  else if (s.missing.tamto) add('critical', 'ยังไม่มีข้อมูลจากแต้มต่อ ตัวเลขด้านล่างจึงมีแค่ของคาร์แคร์');

  if (s.carcare && state.settings.partsCostMode === 'f6' && s.carcare.costRatio != null && s.carcare.costRatio < 0.15) {
    add('warning', `ต้นทุนอะไหล่ที่บันทึกใน F6 มีแค่ ${F.percent(s.carcare.costRatio)} ของยอดขายคาร์แคร์ (ใบรับของเข้าส่วนใหญ่ใส่ราคาทุน 0 บาท) กำไรคาร์แคร์จึงสูงเกินจริง ใส่ราคาทุนตอนรับของใน F6 หรือตั้งค่าประมาณต้นทุนเป็น % ไว้ก่อน`,
      settingsLink('ตั้งค่าต้นทุน', '#parts'));
  }

  const empty = C.splitByMonth(s.start, s.end).map((seg) => seg.key).filter((k) => !(state.expenses[k] || []).length);
  if (empty.length) {
    add('warning', `ยังไม่ได้กรอกค่าใช้จ่ายของเดือน ${empty.map(F.thMonthLong).join(', ')} กำไรสุทธิจึงยังไม่ได้หักเงินเดือน ค่าเช่า ค่าไฟ`,
      settingsLink('กรอกค่าใช้จ่าย', `#month=${empty[empty.length - 1]}`));
  }
}

function setMoney(id, value, missing) {
  $(id).textContent = missing ? '–' : F.baht(value);
}

function renderSummary() {
  const s = summary();
  if (!s) return;
  $('rangeLabel').textContent = F.thRange(s.start, s.end);
  $('updated').textContent = !state.updatedAt ? '' : P.remote ? `· ข้อมูล ณ ${clock(state.updatedAt)}` : `· อัปเดต ${F.thTime(state.updatedAt)} น.`;
  renderNotices(s);

  const nothing = s.missing.f6 && s.missing.tamto;
  const t = s.total;
  const hero = $('heroValue');
  hero.textContent = nothing ? '–' : F.baht(t.net);
  hero.className = `hero-value ${nothing ? '' : t.net >= 0 ? 'pos' : 'neg'}`;
  $('heroSub').textContent = nothing ? '' : `${t.net >= 0 ? '▲ กำไร' : '▼ ขาดทุน'} · ${F.percent(t.sales ? t.net / t.sales : null)} ของยอดขาย`;

  setMoney('tSales', t.sales, nothing);
  setMoney('tCost', t.cost, nothing);
  setMoney('tGross', t.gross, nothing);
  setMoney('tExp', t.expenses, false);
  $('tSalesSub').textContent = [s.carcare && `คาร์แคร์ ${F.baht(s.carcare.sales)}`, s.tro && `ตรอ. ${F.baht(s.tro.sales)}`].filter(Boolean).join(' · ');
  $('tCostSub').textContent = [s.carcare && `อะไหล่ ${F.baht(s.carcare.cost)}`, s.tro && `เงินรับแทน ${F.baht(s.tro.cost)}`].filter(Boolean).join(' · ');
  $('tGrossSub').textContent = t.sales ? `${F.percent(t.gross / t.sales)} ของยอดขาย` : '';
  const manual = t.expenses - (s.tro?.recordedExpenses || 0);
  $('tExpSub').textContent = `กรอกเอง ${F.baht(manual)}${s.tro?.recordedExpenses ? ` · จากแต้มต่อ ${F.baht(s.tro.recordedExpenses)}` : ''}`;

  renderBizTable(s);
  renderCash();
  renderServices(s);
  renderExpenses(s);
}

// ---------------- real money (finance app) ----------------

function shopAccountIds() {
  const excluded = state.settings.financeExcluded || [];
  return (state.finance?.accounts || []).map((a) => a.id).filter((id) => !excluded.includes(id));
}

function signedBaht(v) {
  return `${v > 0 ? '+' : ''}${F.baht(v)}`;
}

function cashFigure(label, value, sub, cls) {
  return h('div', { class: 'cash-fig' }, h('p', { class: 'label' }, label), h('p', { class: `value ${cls || ''}` }, value), h('p', { class: 'tile-sub' }, sub || ''));
}

function renderCash() {
  const host = $('cash');
  const note = $('cashNote');
  const sub = $('cashSub');
  host.textContent = '';
  note.textContent = '';
  sub.textContent = '';
  const fin = state.finance;
  const st = state.status.finance.state;
  if (fin === undefined) {
    host.append(h('p', { class: 'empty' }, st === 'error'
      ? `อ่านแอปการเงินไม่ได้: ${state.status.finance.message}`
      : 'กำลังอ่านยอดจากแอปการเงิน…'));
    return;
  }
  if (!fin || !fin.days.length) {
    host.append(h('p', { class: 'empty' }, P.remote
      ? 'ยังไม่มียอดปิดรายวันจากแอปการเงินที่ร้าน'
      : 'ยังไม่มียอดปิดรายวันในแอปการเงินของเครื่องนี้ กด "ปิดยอดวันนี้" แล้วกรอกเงินสดและยอดบัญชีของร้านตอนปิดร้าน ตัวเลขจะขึ้นที่นี่'));
    return;
  }
  const ids = shopAccountIds();
  const names = fin.accounts.filter((a) => ids.includes(a.id)).map((a) => a.name);
  if (!ids.length) {
    host.append(h('p', { class: 'empty' }, P.remote
      ? 'ยังไม่ได้เลือกบัญชีของร้านในหน้าตั้งค่าที่คอมในร้าน'
      : 'ยังไม่ได้เลือกบัญชีของร้าน กด "เลือกบัญชีของร้าน" แล้วติ๊กบัญชีที่เป็นเงินของร้าน'));
    return;
  }
  sub.textContent = `จากยอดปิดรายวันในแอปการเงิน · ${names.join(', ')}`;
  const { start, end } = state;
  const ch = C.financeChange(fin, ids, start, end);
  if (!ch) {
    host.append(h('p', { class: 'empty' }, `ยังไม่มียอดปิดถึง ${F.thDate(end)} (เริ่มปิดยอดวันที่ ${F.thDate(fin.days[0].date)})`));
    return;
  }
  const s = summary();
  const hasProfit = s && !(s.missing.f6 && s.missing.tamto);
  const cmp = C.financeCompareRange(ch, start, end);
  const comparable = hasProfit && cmp?.same;
  const gap = comparable ? s.total.net - ch.change : null;

  host.append(h('div', { class: 'cash-grid' },
    cashFigure(`เงินของร้าน ณ ${F.thDate(ch.lastDate)}`, F.baht(ch.endBalance), `${names.length} บัญชี`),
    ch.inRange
      ? cashFigure('เงินเพิ่ม/ลดในช่วงนี้', signedBaht(ch.change), `เทียบกับยอดปิด ${F.thDate(ch.baseDate)}`, ch.change >= 0 ? 'pos' : 'neg')
      : cashFigure('เงินเพิ่ม/ลดในช่วงนี้', '–', 'ยังไม่ได้ปิดยอดในช่วงนี้'),
    cashFigure('กำไรสุทธิตามระบบ', hasProfit ? F.baht(s.total.net) : '–', hasProfit ? 'F6 + แต้มต่อ − ค่าใช้จ่าย' : 'รอข้อมูลจาก F6/แต้มต่อ'),
    cashFigure('ส่วนต่าง', comparable ? F.baht(Math.abs(gap)) : '–',
      !comparable ? 'ช่วงวันยังไม่ตรงกัน' : Math.abs(gap) < 1 ? 'ตรงกัน' : gap > 0 ? 'กำไรมากกว่าเงินที่เพิ่ม' : 'เงินเพิ่มมากกว่ากำไร'),
  ));

  if (!ch.inRange) {
    note.append(`ยังไม่มียอดปิดของ ${F.thRange(start, end)} (ปิดยอดล่าสุดวันที่ ${F.thDate(ch.lastDate)})${P.remote ? '' : ' กด "ปิดยอดวันนี้" หลังปิดร้าน แล้วตัวเลขจะขึ้น'}`);
  } else if (comparable) {
    if (gap >= 1) note.append('เงินจริงเพิ่มน้อยกว่ากำไรตามระบบ อาจเป็นต้นทุนที่ไม่ได้บันทึก (เช่น ราคาทุนอะไหล่ที่เป็น 0 ใน F6) เงินที่หยิบไปใช้ส่วนตัว หรือลูกค้าค้างจ่าย');
    else if (gap <= -1) note.append('เงินจริงเพิ่มมากกว่ากำไรตามระบบ อาจเป็นเงินรับแทน (ภาษีรถ พ.ร.บ. ประกัน) ที่ยังไม่ได้นำส่ง การเติมเงินทุน หรือรายได้ที่ไม่ได้บันทึกในระบบ');
  } else if (hasProfit && cmp) {
    const why = ch.fromFirstClose ? `เริ่มปิดยอดวันที่ ${F.thDate(ch.baseDate)}` : `ปิดยอดล่าสุดวันที่ ${F.thDate(ch.lastDate)}`;
    note.append(`${why} จึงยังเทียบกับกำไรของช่วงที่เลือกไม่ได้ `,
      P.remote ? '' : h('button', { class: 'link-btn', type: 'button', onclick: () => { setRange('custom', cmp.start, cmp.end); loadAll(); } }, `เทียบช่วง ${F.thRange(cmp.start, cmp.end)}`));
  } else if (hasProfit) {
    note.append(`มียอดปิดแค่วันที่ ${F.thDate(ch.baseDate)} ต้องมียอดปิดอย่างน้อย 2 วันจึงจะเห็นเงินเพิ่ม/ลด`);
  }
}

function moneyCell(v, cls) {
  if (v == null) return h('td', { class: 'muted' }, '–');
  return h('td', { class: [cls, v < 0 ? 'neg-text' : ''].filter(Boolean).join(' ') || null }, F.baht(v));
}

function renderBizTable(s) {
  const table = $('bizTable');
  table.textContent = '';
  table.append(h('thead', {}, h('tr', {}, ['', 'ยอดขาย', 'ต้นทุน', 'กำไรขั้นต้น', 'ค่าใช้จ่าย', 'กำไร/ขาดทุน'].map((x) => h('th', { scope: 'col' }, x)))));
  const body = h('tbody');
  const swatch = (color) => h('span', { class: 'swatch', style: `background:${color}`, 'aria-hidden': 'true' });

  if (s.carcare) {
    const c = s.carcare;
    body.append(h('tr', {}, h('td', {}, swatch('var(--carcare)'), 'คาร์แคร์ (F6)',
      state.settings.partsCostMode === 'percent' ? h('span', { class: 'tag' }, `ต้นทุนประมาณ ${state.settings.partsCostPercent}%`) : null),
    moneyCell(c.sales), moneyCell(c.cost), moneyCell(c.gross), moneyCell(s.expenses.carcare), moneyCell(c.gross - s.expenses.carcare)));
  } else {
    body.append(h('tr', {}, h('td', {}, swatch('var(--carcare)'), 'คาร์แคร์ (F6)', h('span', { class: 'tag' }, 'ยังไม่มีข้อมูล')), moneyCell(null), moneyCell(null), moneyCell(null), moneyCell(null), moneyCell(null)));
  }

  if (s.tro) {
    const r = s.tro;
    body.append(h('tr', {}, h('td', {}, swatch('var(--tro)'), 'ตรอ. (แต้มต่อ) รวม'),
      moneyCell(r.sales), moneyCell(r.cost), moneyCell(r.gross), moneyCell(s.expenses.tro), moneyCell(r.gross - s.expenses.tro)));
    if (s.branches.length > 1) {
      for (const b of s.branches) {
        body.append(h('tr', { class: 'sub-row' },
          h('td', { class: 'muted', style: 'padding-left:28px' }, b.name, b.estimated ? h('span', { class: 'tag' }, 'ประมาณ') : null),
          moneyCell(b.gross, 'muted'), moneyCell(b.gross - b.own, 'muted'), moneyCell(b.own, 'muted'), h('td'), h('td')));
      }
    }
  } else {
    body.append(h('tr', {}, h('td', {}, swatch('var(--tro)'), 'ตรอ. (แต้มต่อ)', h('span', { class: 'tag' }, 'ยังไม่มีข้อมูล')), moneyCell(null), moneyCell(null), moneyCell(null), moneyCell(null), moneyCell(null)));
  }

  body.append(h('tr', {}, h('td', {}, 'ค่าใช้จ่ายส่วนกลาง'), h('td'), h('td'), h('td'), moneyCell(s.expenses.shared), moneyCell(-s.expenses.shared)));
  const t = s.total;
  body.append(h('tr', { class: 'total' }, h('td', {}, 'รวมทั้งหมด'), moneyCell(t.sales), moneyCell(t.cost), moneyCell(t.gross), moneyCell(t.expenses), moneyCell(t.net)));
  table.append(body);

  const notes = [];
  if (s.branches.some((b) => b.estimated)) {
    notes.push('"ประมาณ" = แต้มต่อให้ดูรายงานกำไรได้ทีละสาขา (สาขาที่ใช้งานอยู่) สาขานี้จึงคิดกำไรจากค่าบริการ ไม่รวมภาษีรถ เบี้ย พ.ร.บ./ประกันที่รับแทน และยังไม่รวมค่าคอม');
  }
  $('bizNote').textContent = notes.join(' ');
}

function renderServices(s) {
  const host = $('services');
  if (!s.tro) {
    host.textContent = '';
    host.append(h('p', { class: 'empty' }, 'ยังไม่มีข้อมูลจากแต้มต่อ'));
    $('servicesSub').textContent = '';
    return;
  }
  $('servicesSub').textContent = `จากรายงานกำไรของแต้มต่อ${s.activeBranchName ? ` · ${s.activeBranchName}` : ''} (หักเงินที่รับแทนแล้ว)`;
  rankedBars(host, Object.entries(s.services).map(([label, value]) => ({ label, value })), { format: F.baht, color: 'var(--tro)' });
}

function renderExpenses(s) {
  const host = $('expenses');
  host.textContent = '';
  let any = false;
  for (const seg of C.splitByMonth(s.start, s.end)) {
    const items = state.expenses[seg.key] || [];
    const days = C.daysInclusive(seg.start, seg.end);
    const total = C.daysInMonth(seg.key);
    const share = days / total;
    host.append(h('p', { class: 'sub', style: 'margin-top:6px' }, `${F.thMonthLong(seg.key)}${days < total ? ` (${days}/${total} วัน)` : ''}`));
    if (!items.length) {
      host.append(h('div', { class: 'exp-row' }, h('span', { class: 'muted' }, 'ยังไม่ได้กรอก'), settingsLink('กรอก', `#month=${seg.key}`)));
      continue;
    }
    for (const it of items) {
      any = true;
      const left = (it.biz === 'carcare' && s.missing.f6) || (it.biz === 'tro' && s.missing.tamto);
      host.append(h('div', { class: 'exp-row' },
        h('span', {}, it.name || '(ไม่มีชื่อ)', h('span', { class: 'tag' }, F.BIZ_LABEL[it.biz] || 'ส่วนกลาง'), left ? h('span', { class: 'tag' }, 'ยังไม่นับ: ไม่มียอดขาย') : null),
        h('span', { class: left ? 'amt muted' : 'amt' }, F.baht((Number(it.amount) || 0) * share))));
    }
  }
  if (s.tro?.recordedExpenses) {
    any = true;
    host.append(h('div', { class: 'exp-row' }, h('span', {}, 'ค่าใช้จ่ายที่บันทึกในแต้มต่อ', h('span', { class: 'tag' }, 'ตรอ.')), h('span', { class: 'amt' }, F.baht(s.tro.recordedExpenses))));
  }
  if (any) host.append(h('div', { class: 'exp-row', style: 'font-weight:600' }, h('span', {}, 'รวม'), h('span', { class: 'amt' }, F.baht(s.total.expenses))));
}

function trendRows() {
  const rows = [];
  for (const seg of C.lastMonths(today(), 12)) {
    const m = state.trend.get(seg.key);
    if (!m) continue;
    const s = C.summarize({
      f6Segs: m.f6 ? [m.f6] : null,
      tamtoSegs: m.tamto ? [m.tamto] : null,
      settings: state.settings,
      expensesByMonth: state.expenses,
      start: seg.start,
      end: seg.end,
      branchNames: P.branchNames,
    });
    const has = Boolean(m.f6 || m.tamto);
    const ch = state.finance ? C.financeChange(state.finance, shopAccountIds(), seg.start, seg.end) : null;
    const cash = ch && ch.inRange && !(ch.fromFirstClose && ch.baseDate === ch.lastDate) ? ch : null;
    const missingNote = !m.f6 && m.tamto ? ' (ไม่รวม F6)' : m.f6 && !m.tamto ? ' (ไม่รวมแต้มต่อ)' : '';
    rows.push({
      key: seg.key,
      label: F.thMonth(seg.key),
      title: `${F.thMonthLong(seg.key)}${seg.full ? '' : ` (ถึง ${F.thDate(seg.end)})`}${missingNote}`,
      values: { carcare: s.carcare?.gross || 0, tro: s.tro?.gross || 0 },
      net: has ? s.total.net : null,
      s,
      cash,
      cashPartial: Boolean(cash && (cash.fromFirstClose || cash.lastDate < seg.end)),
      partial: !seg.full,
      tipRows: [
        { color: 'var(--carcare)', value: s.carcare ? F.baht(s.carcare.gross) : '–', label: 'กำไรขั้นต้น คาร์แคร์' },
        { color: 'var(--tro)', value: s.tro ? F.baht(s.tro.gross) : '–', label: 'กำไรขั้นต้น ตรอ.' },
        { keyClass: 'none', value: F.baht(-s.total.expenses), label: 'ค่าใช้จ่าย' },
        { keyClass: 'net', value: has ? F.baht(s.total.net) : '–', label: 'กำไร/ขาดทุนสุทธิ', net: true },
        ...(state.finance?.days.length ? [{ keyClass: 'none', value: cash ? signedBaht(cash.change) : '–', label: 'เงินเพิ่ม/ลดจริง' }] : []),
      ],
    });
  }
  return rows;
}

function renderTrend() {
  const rows = trendRows();
  const host = $('trend');
  const legend = $('trendLegend');
  legend.textContent = '';
  legend.append(
    h('span', {}, h('span', { class: 'key-rect', style: 'background:var(--carcare)' }), 'กำไรขั้นต้น คาร์แคร์'),
    h('span', {}, h('span', { class: 'key-rect', style: 'background:var(--tro)' }), 'กำไรขั้นต้น ตรอ.'),
    h('span', {}, h('span', { class: 'key-line' }), 'กำไร/ขาดทุนสุทธิ (หลังหักค่าใช้จ่าย)'),
  );
  host.querySelectorAll('.chart-msg').forEach((n) => n.remove());
  const loaded = rows.length > 0;
  const anyData = rows.some((r) => r.net != null);
  if (!anyData) {
    host.querySelectorAll('svg, .tip').forEach((n) => n.remove());
    host.append(h('p', { class: 'chart-msg' }, loaded
      ? P.remote ? 'ยังไม่มีข้อมูลย้อนหลังจากร้าน' : 'ยังไม่มีข้อมูลย้อนหลัง เข้าสู่ระบบ F6 และแต้มต่อก่อน แล้วกด "ดึงข้อมูลใหม่"'
      : 'กำลังรอข้อมูล…'));
  } else {
    trendChart(host, rows, {
      series: [{ key: 'carcare', label: 'คาร์แคร์', color: 'var(--carcare)' }, { key: 'tro', label: 'ตรอ.', color: 'var(--tro)' }],
      axisFormat: F.axis,
      netLabel: 'กำไร/ขาดทุนสุทธิ',
    });
  }

  const table = $('trendTable');
  table.textContent = '';
  const withCash = Boolean(state.finance?.days.length);
  const heads = ['เดือน', 'ยอดขาย', 'กำไรขั้นต้น คาร์แคร์', 'กำไรขั้นต้น ตรอ.', 'ค่าใช้จ่าย', 'กำไร/ขาดทุนสุทธิ', withCash && 'เงินเพิ่ม/ลดจริง'].filter(Boolean);
  table.append(h('thead', {}, h('tr', {}, heads.map((x) => h('th', { scope: 'col' }, x)))));
  const body = h('tbody');
  for (const r of [...rows].reverse()) {
    const cashCell = !withCash ? null : r.cash ? moneyCell(r.cash.change) : moneyCell(null);
    if (r.cashPartial) {
      cashCell.title = `นับจากยอดปิด ${F.thDate(r.cash.baseDate)} ถึง ${F.thDate(r.cash.lastDate)}`;
      cashCell.textContent += ' *';
    }
    body.append(h('tr', {}, h('td', {}, r.title), moneyCell(r.s.total.sales), moneyCell(r.s.carcare ? r.s.carcare.gross : null), moneyCell(r.s.tro ? r.s.tro.gross : null), moneyCell(r.s.total.expenses), moneyCell(r.net), cashCell));
  }
  table.append(body);

  const failed = [...state.trend.values()].filter((m) => m.failed).map((m) => F.thMonth(m.seg.key));
  const notes = ['เดือนปัจจุบันนับถึงวันนี้', 'เดือนที่ยังไม่ได้กรอกค่าใช้จ่ายจะยังไม่ได้หักค่าใช้จ่าย'];
  if (state.finance?.days.length) notes.push('เงินเพิ่ม/ลดจริงมาจากยอดปิดรายวันในแอปการเงิน (* = ปิดยอดไม่ครบเดือน)');
  if (failed.length) notes.push(`ดึงข้อมูลบางส่วนของเดือน ${failed.join(', ')} ไม่ได้ กด "ดึงข้อมูลใหม่" เพื่อลองอีกครั้ง`);
  $('trendNote').textContent = notes.join(' · ');
}

// ---------------- cars at both businesses ----------------

async function findCars() {
  const host = $('cars');
  const button = $('findCars');
  host.textContent = '';
  const { start, end } = state;
  if (C.daysInclusive(start, end) > 62) {
    host.append(h('p', { class: 'empty' }, 'ช่วงที่เลือกยาวเกิน 62 วัน เลือกช่วงที่สั้นลงก่อน เช่น "เดือนนี้" หรือ "เดือนที่แล้ว"'));
    return;
  }
  button.disabled = true;
  host.append(h('p', { class: 'empty' }, 'กำลังค้นหา… (บิลของแต้มต่อทั้งเดือนใช้เวลาสักครู่)'));
  const loader = P.newLoader();
  try {
    const segs = C.splitByMonth(start, end);
    const orders = (await Promise.all(segs.map((s) => loader.f6Orders(s)))).flat();
    const bills = (await inOrder(segs, (s) => loader.tamtoBills(s))).flat();
    const result = C.matchCars(orders, bills);
    host.textContent = '';
    host.append(h('p', {}, `${F.thRange(start, end)}: รถที่เข้าคาร์แคร์ ${result.carcareCars} คัน ใช้บริการ ตรอ. ด้วย `,
      h('strong', {}, `${result.both.length} คัน`), ` (${F.percent(result.carcareCars ? result.both.length / result.carcareCars : null, 0)})`));
    if (result.both.length) {
      const table = h('table', { class: 'data' });
      table.append(h('thead', {}, h('tr', {}, ['ทะเบียน', 'ลูกค้า', 'ยอดคาร์แคร์', 'ยอด ตรอ.', 'รวม'].map((x, i) => h('th', { scope: 'col', style: i === 1 ? 'text-align:left' : null }, x)))));
      const body = h('tbody');
      for (const car of result.both.slice(0, 300)) {
        body.append(h('tr', {},
          h('td', {}, car.plate),
          h('td', { style: 'text-align:left;white-space:normal' }, car.name || car.tamtoName),
          moneyCell(car.f6Total), moneyCell(car.tamtoTotal), moneyCell(car.f6Total + car.tamtoTotal)));
      }
      table.append(body);
      host.append(h('div', { class: 'table-wrap', style: 'margin-top:8px' }, table));
    }
    host.append(h('p', { class: 'note' }, 'ยอด ตรอ. คือเงินที่รับตามบิล (รวมภาษีรถ เบี้ย พ.ร.บ.) ของสาขาที่ใช้งานอยู่ในแต้มต่อ · เทียบจากทะเบียนและจังหวัด'));
  } catch (err) {
    host.textContent = '';
    const msg = err.kind === 'login' ? `ต้องเข้าสู่ระบบ ${err.site === 'f6' ? 'F6' : 'แต้มต่อ'} ก่อน` : `ค้นหาไม่สำเร็จ: ${err.message || err}`;
    host.append(h('p', { class: 'empty' }, msg));
    if (err.kind !== 'login') console.error(err);
  } finally {
    await loader.close();
    button.disabled = false;
  }
}

// ---------------- controls ----------------

function setRange(preset, start, end) {
  state.preset = preset;
  if (preset !== 'custom') ({ start, end } = C.presetRange(preset, today()));
  state.start = start;
  state.end = end;
  $('from').value = start;
  $('to').value = end;
  for (const b of document.querySelectorAll('.presets button')) b.setAttribute('aria-checked', String(b.dataset.preset === preset));
  try { localStorage.setItem('sp:preset', preset); } catch { /* ignore */ }
  $('cars').textContent = '';
}

function bind() {
  for (const b of document.querySelectorAll('.presets button')) {
    b.addEventListener('click', () => {
      setRange(b.dataset.preset);
      loadAll();
    });
  }
  $('customRange').addEventListener('submit', (e) => {
    e.preventDefault();
    let a = $('from').value;
    let b = $('to').value;
    if (!a || !b) return;
    if (a > b) [a, b] = [b, a];
    if (b > today()) b = today();
    setRange('custom', a, b);
    loadAll();
  });
  $('refresh').addEventListener('click', () => {
    state.trend.clear();
    loadAll({ fresh: true });
  });
  $('findCars').addEventListener('click', findCars);
  $('closeDay').addEventListener('click', () => P.openSite('finance'));
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'visible' && await P.hasOpenTab('finance')) loadFinance({ fresh: true });
  });
  $('trendToggle').addEventListener('click', () => {
    state.showTrendTable = !state.showTrendTable;
    $('trendTableWrap').hidden = !state.showTrendTable;
    $('trend').hidden = state.showTrendTable;
    $('trendLegend').hidden = state.showTrendTable;
    $('trendToggle').textContent = state.showTrendTable ? 'ดูเป็นกราฟ' : 'ดูเป็นตาราง';
    if (!state.showTrendTable) renderTrend();
  });
  let resizeTimer;
  new ResizeObserver(() => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (state.trend.size && !state.showTrendTable) renderTrend(); }, 150);
  }).observe($('trend'));

  P.onPublishChange?.(async () => {
    state.publish = await P.publishInfo();
    renderStatus();
  });
  P.onChange(async () => {
    state.settings = await P.settings();
    state.expenses = await P.expenses();
    renderSummary();
    renderTrend();
  });
}

export async function start(provider) {
  P = provider;
  await P.init();
  state.settings = await P.settings();
  state.expenses = await P.expenses();
  state.publish = P.publishInfo ? await P.publishInfo() : null;
  document.body.classList.toggle('remote', Boolean(P.remote));
  bind();
  let preset = 'thisMonth';
  try { preset = localStorage.getItem('sp:preset') || preset; } catch { /* ignore */ }
  if (preset === 'custom') preset = 'thisMonth';
  setRange(preset);
  renderStatus();
  renderTrend();
  loadAll();
}

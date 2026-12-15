const whole = new Intl.NumberFormat('th-TH', { maximumFractionDigits: 0 });
const dayFmt = new Intl.DateTimeFormat('th-TH', { day: 'numeric', month: 'short', year: 'numeric' });
const dayNoYear = new Intl.DateTimeFormat('th-TH', { day: 'numeric', month: 'short' });
const monthFmt = new Intl.DateTimeFormat('th-TH', { month: 'short', year: '2-digit' });
const monthLong = new Intl.DateTimeFormat('th-TH', { month: 'long', year: 'numeric' });
const timeFmt = new Intl.DateTimeFormat('th-TH', { hour: '2-digit', minute: '2-digit' });

const MINUS = '−';

export function baht(value) {
  const v = Math.round(value || 0);
  return `${v < 0 ? MINUS : ''}฿${whole.format(Math.abs(v))}`;
}

export function percent(ratio, digits = 1) {
  if (ratio == null || !Number.isFinite(ratio)) return '–';
  return `${(ratio * 100).toFixed(digits).replace('-', MINUS)}%`;
}

// Axis ticks: in full under 10,000, compact above.
export function axis(value) {
  const a = Math.abs(value);
  const sign = value < 0 ? MINUS : '';
  if (a >= 1e6) return `${sign}${(a / 1e6).toFixed(a % 1e6 === 0 ? 0 : 1)}M`;
  if (a >= 1e4) return `${sign}${Math.round(a / 1e3)}K`;
  return `${sign}${whole.format(a)}`;
}

function date(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function thDate(s) {
  return dayFmt.format(date(s));
}

export function thRange(start, end) {
  if (start === end) return thDate(start);
  if (start.slice(0, 4) === end.slice(0, 4)) return `${dayNoYear.format(date(start))} – ${thDate(end)}`;
  return `${thDate(start)} – ${thDate(end)}`;
}

export function thMonth(key) {
  return monthFmt.format(date(`${key}-01`));
}

export function thMonthLong(key) {
  return monthLong.format(date(`${key}-01`));
}

export function thTime(d) {
  return timeFmt.format(d);
}

export const BIZ_LABEL = { carcare: 'คาร์แคร์', tro: 'ตรอ.', shared: 'ส่วนกลาง' };

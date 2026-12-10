// Number, change and time formatting shared by the chat message and the full page.

export const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const MINUS = '−';

export function grouped(n, decimals = 2) {
  const [i, f] = Math.abs(n).toFixed(decimals).split('.');
  return i.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (f ? '.' + f : '');
}

// Lakh grouping: 128075 -> ₹1,28,075
export function inr(n) {
  const s = String(Math.round(Math.abs(n)));
  let head = s.slice(0, -3);
  const tail = s.slice(-3);
  const parts = [];
  while (head.length > 2) { parts.unshift(head.slice(-2)); head = head.slice(0, -2); }
  if (head) parts.unshift(head);
  return (n < 0 ? MINUS : '') + '₹' + [...parts, tail].join(',');
}

export const sign = (n) => (n < 0 ? MINUS : '+');
export const arrow = (n) => (n > 0 ? '▲' : n < 0 ? '▼' : '•');
export const pctStr = (p) => (p == null ? '–' : sign(p) + Math.abs(p).toFixed(2) + '%');

export function chgStr(c, { money = false, price = null } = {}) {
  if (c == null) return '';
  if (money) return sign(c) + inr(Math.abs(c)).replace(MINUS, '');
  const a = Math.abs(c);
  // 4 decimals only for small moves in small prices (e.g. USD/INR); indices keep 2
  return sign(c) + grouped(a, a >= 1 || (price != null && Math.abs(price) >= 1000) ? 2 : 4);
}

export function priceStr(n) {
  if (n == null) return '–';
  return grouped(n, n >= 10 ? 2 : 4);
}

// ---------- The brief's time zone, without relying on Intl time-zone data ----------

function nthSundayUtc(year, month, n) {
  // month 0-based; returns day-of-month of the nth Sunday
  const first = new Date(Date.UTC(year, month, 1)).getUTCDay();
  return 1 + ((7 - first) % 7) + 7 * (n - 1);
}

// US Eastern: DST from 2nd Sunday of March 2:00 local (07:00 UTC)
// until 1st Sunday of November 2:00 local (06:00 UTC).
export function tzOffsetHours(ms) {
  const y = new Date(ms).getUTCFullYear();
  const start = Date.UTC(y, 2, nthSundayUtc(y, 2, 2), 7);
  const end = Date.UTC(y, 10, nthSundayUtc(y, 10, 1), 6);
  return ms >= start && ms < end ? -4 : -5;
}

export function tzParts(ms = Date.now()) {
  const off = tzOffsetHours(ms);
  const d = new Date(ms + off * 3600e3);
  return {
    year: d.getUTCFullYear(), month: d.getUTCMonth(), day: d.getUTCDate(), weekday: d.getUTCDay(),
    hour: d.getUTCHours(), minute: d.getUTCMinutes(), zone: off === -4 ? 'EDT' : 'EST',
  };
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function tzDateLine(ms = Date.now()) {
  const p = tzParts(ms);
  const h12 = p.hour % 12 || 12;
  return {
    date: `${DAYS[p.weekday]} · ${MONTHS[p.month]} ${p.day} ${p.year}`,
    short: `${DAYS[p.weekday].slice(0, 3)} ${MONTHS[p.month].slice(0, 3)} ${p.day}`,
    time: `${h12}:${String(p.minute).padStart(2, '0')} ${p.hour < 12 ? 'AM' : 'PM'} ${p.zone}`,
  };
}

export function ago(when, now) {
  if (!when) return '';
  const mins = Math.floor((now - when) / 60000);
  if (mins < 60) return `${Math.max(mins, 1)}m ago`;
  if (mins < 48 * 60) return `${Math.floor(mins / 60)}h ago`;
  return `${Math.floor(mins / 1440)}d ago`;
}

// The chat summary (Telegram HTML; at most 4096 characters of visible text).
import { INDICES, AI_STOCKS, CRYPTO } from './config.js';
import * as CONFIG from './config.js';
import { esc, arrow, chgStr, pctStr, priceStr, inr, tzDateLine } from './format.js';

const MAX_VISIBLE = 4000;
const visibleLength = (html) => html.replace(/<[^>]+>/g, '').replace(/&(lt|gt|amp|quot);/g, '_').length;

function changeText(x, money = false) {
  if (!x || x.pct == null) return '–';
  const c = chgStr(x.chg, { money, price: x.lastNum });
  return `${arrow(x.pct)} ${c} (${pctStr(x.pct)})`;
}

function weatherLines(weather) {
  const short = CONFIG.SHORT_NAMES || {};
  const out = [];
  for (const r of weather) {
    if (r.error) continue;
    const w = r.value;
    const u = '°' + w.units;
    out.push(`<b>${esc(short[w.label] || w.label)}</b> ${Math.round(w.now)}${u}, feels ${Math.round(w.nowFeels)}° · ${esc(w.cond)} · H ${Math.round(w.hi)}° L ${Math.round(w.lo)}° · rain ${Math.round(w.rainPct)}%`);
    if (w.wear) out.push(`👕 <i>${esc(w.wear)}</i>`);
  }
  return out;
}

function marketLines(d) {
  const out = [];
  if (d.fx.value) out.push(`USD/INR <b>${d.fx.value.last}</b>  ${changeText(d.fx.value)}`);
  const q = d.quotes.value || {};
  for (const [sym, label] of INDICES) {
    if (q[sym]) out.push(`${esc(label)} <b>${esc(q[sym].last)}</b>  ${changeText(q[sym])}`);
  }
  const m = d.metals.value;
  if (m) {
    out.push(`Gold 24K <b>${inr(m.GOLD24.lastNum)}</b>/10g  ${changeText(m.GOLD24, true)}`);
    out.push(`Gold 22K <b>${inr(m.GOLD22.lastNum)}</b>/10g  ${changeText(m.GOLD22, true)}`);
    out.push(`Silver <b>${inr(m.SILVER.lastNum)}</b>/kg  ${changeText(m.SILVER, true)}`);
  }
  return out;
}

function stockLines(d) {
  const q = d.quotes.value || {};
  return AI_STOCKS.filter(([s]) => q[s]).map(([s]) => `${s} <b>${esc(q[s].last)}</b>  ${changeText(q[s])}`);
}

function cryptoLines(d) {
  const c = d.crypto.value || {};
  return CRYPTO.filter(([s]) => c[s]).map(([s, , short]) => `${short} <b>${priceStr(c[s].lastNum)}</b>  ${changeText(c[s])}`);
}

function newsLines(groups, perGroup, spaced = false) {
  const out = [];
  for (const g of groups) {
    const items = (g.value || []).slice(0, perGroup);
    if (!items.length) continue;
    if (spaced && out.length) out.push('');
    out.push(`<b>${esc(g.name)}</b>`);
    for (const it of items) out.push(`• <a href="${esc(it.link)}">${esc(it.title)}</a>`);
  }
  return out;
}

function fit(build, steps) {
  // Shrink the lists until the message fits Telegram's limit.
  for (const n of steps) {
    const text = build(n);
    if (visibleLength(text) <= MAX_VISIBLE) return text;
  }
  return build(0);
}

// The brief as three chat messages: numbers, headlines, topics you follow.
export function buildMessages(d) {
  const when = tzDateLine(d.builtAt);
  const numbers = [
    `<b>☀️ Daily brief · ${when.short}</b>`,
    `<i>Updated ${when.time}</i>`,
    '',
    '<b>🌤 Weather</b>', ...weatherLines(d.weather),
    '',
    '<b>📈 Markets</b>', ...marketLines(d),
    '',
    '<b>🤖 AI stocks</b>', ...stockLines(d),
    '',
    '<b>🪙 Crypto (24h)</b>', ...cryptoLines(d),
  ].join('\n');
  const headlines = fit((n) => ['<b>📰 Headlines</b>', '', ...newsLines(d.sites, n, true)].join('\n'), [6, 5, 4, 3, 2]);
  const following = fit((n) => ['<b>🔎 Following</b>', '', ...newsLines(d.topics, n, true)].join('\n'), [5, 4, 3, 2]);
  return [numbers, headlines, following];
}

// Kept for the single-message summary (unused by the GitHub bot).
export function buildMessage(d) {
  return buildMessages(d).join('\n\n');
}

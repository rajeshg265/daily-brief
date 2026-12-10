// The full brief as an HTML fragment. Styles live in src/page.css; the tab switcher is
// BRIEF_JS, which each page shell runs after the fragment is in the document.
import { INDICES, AI_STOCKS, CRYPTO } from './config.js';
import * as CONFIG from './config.js';
import { esc, arrow, chgStr, pctStr, priceStr, inr, tzDateLine, tzParts, ago } from './format.js';

const cls = (p) => (p > 0 ? 'up' : p < 0 ? 'down' : 'flat');

function changeCell(x, money = false) {
  if (!x || x.pct == null) return '<td class="chg">–</td>';
  const c = chgStr(x.chg, { money, price: x.lastNum });
  return `<td class="chg ${cls(x.pct)}"><span class="cv">${arrow(x.pct)} ${c}</span><span class="cp">${pctStr(x.pct)}</span></td>`;
}

const row = (name, sub, price, x, money) =>
  `<tr><td class="name">${esc(name)}${sub ? `<span class="sub">${esc(sub)}</span>` : ''}</td><td class="px">${price}</td>${changeCell(x, money)}</tr>`;

const failed = (what) => `<p class="err">Couldn’t load ${esc(what)} right now.</p>`;
const card = (title, body, href, sub = '') =>
  `<div class="card"><h2>${href ? `<a href="${esc(href)}">${esc(title)}</a>` : esc(title)}${sub ? ` <span class="sub">${esc(sub)}</span>` : ''}</h2>${body}</div>`;

function kpis(d) {
  const out = [];
  const k = (label, value, x) => out.push(
    `<div class="kpi"><div class="k">${esc(label)}</div><div class="v">${value}</div>`
    + `<div class="d ${cls(x.pct)}">${chgStr(x.chg, { price: x.lastNum })} (${pctStr(x.pct)})</div></div>`);
  if (d.fx.value) k('USD / INR', d.fx.value.last, d.fx.value);
  const q = d.quotes.value || {};
  for (const [s, label] of INDICES) if (q[s]) k(label, esc(q[s].last), q[s]);
  const btc = d.crypto.value && d.crypto.value.BTCUSDT;
  if (btc) k('Bitcoin', priceStr(btc.lastNum).replace(/\.\d+$/, ''), btc);
  return `<div class="kpis">${out.join('')}</div>`;
}

function weatherBlock(d) {
  const cards = d.weather.map((r) => {
    if (r.error) return `<div class="card wx">${failed('this forecast')}</div>`;
    const w = r.value;
    const u = '°' + w.units;
    return `<div class="card wx"><div class="wx-city">${esc(w.label)}</div>`
      + `<div class="wx-now">${Math.round(w.now)}${u}<span>feels ${Math.round(w.nowFeels)}°</span></div>`
      + `<div class="wx-day">${esc(w.cond)} · H ${Math.round(w.hi)}° L ${Math.round(w.lo)}° · rain ${Math.round(w.rainPct)}%</div>`
      + (w.wear ? `<div class="wear"><span>Wear</span> ${esc(w.wear)}</div>` : '')
      + '</div>';
  });
  return `<div class="grid">${cards.join('')}</div>`;
}

function marketPanels(d) {
  const q = d.quotes.value || {};
  const rows = [];
  for (const [s, label] of INDICES) rows.push(q[s] ? row(label, '', esc(q[s].last), q[s]) : row(label, '', '–', null));
  rows.push(d.fx.value ? row('USD / INR', '', d.fx.value.last, d.fx.value) : row('USD / INR', '', '–', null));
  const indices = card('Indices & USD/INR',
    (d.quotes.error && !d.fx.value ? failed('market prices') : `<table>${rows.join('')}</table>`)
    + '<p class="note">Last trade or previous close · change vs prior close</p>');

  const m = d.metals.value;
  const metals = m
    ? card(CONFIG.METALS_LABEL || 'Gold & silver', '<table>'
      + row('Gold 24K', 'per 10 g', inr(m.GOLD24.lastNum), m.GOLD24, true)
      + row('Gold 22K', 'per 10 g', inr(m.GOLD22.lastNum), m.GOLD22, true)
      + row('Silver', 'per kg', inr(m.SILVER.lastNum), m.SILVER, true) + '</table>', '', `IBJA ${m.asof}`)
    : card(CONFIG.METALS_LABEL || 'Gold & silver', failed('gold and silver rates'));

  const c = d.crypto.value;
  const crypto = d.crypto.error ? card('Crypto', failed('crypto prices'))
    : card('Crypto', `<table>${CRYPTO.map(([s, label]) => (c[s] ? row(label, s, priceStr(c[s].lastNum), c[s]) : row(label, s, '–', null))).join('')}</table>`
      + '<p class="note">Binance spot, USDT · change over 24 hours</p>');

  const stocks = card('AI stocks', d.quotes.error ? failed('stock prices')
    : `<table>${AI_STOCKS.map(([s, label]) => (q[s] ? row(label, s, esc(q[s].last), q[s]) : row(label, s, '–', null))).join('')}</table>`);

  return `<div class="flow">${indices}${metals}${crypto}${stocks}</div>`;
}

function newsCards(g, now, emptyText) {
  if (g.error) return card(g.name, failed('this source'), g.home);
  if (!g.value || !g.value.length) return card(g.name, `<p class="quiet">${emptyText}</p>`, g.home);
  const li = (it) => {
    const meta = [it.src, it.time, ago(it.when, now)].filter(Boolean).join(' · ');
    return `<li><a href="${esc(it.link)}">${esc(it.title)}</a>${meta ? `<span class="meta">${esc(meta)}</span>` : ''}</li>`;
  };
  if (!g.value.some((it) => it.group)) return card(g.name, '<ol>' + g.value.map(li).join('') + '</ol>', g.home);
  // Items with a group (a site's own sections) get a card per group, in order.
  const groups = [];
  for (const it of g.value) {
    if (!groups.length || groups[groups.length - 1].name !== it.group) groups.push({ name: it.group, items: [] });
    groups[groups.length - 1].items.push(it);
  }
  return groups.map((x) => card(`${g.name} · ${x.name}`, `<ol>${x.items.map(li).join('')}</ol>`, g.home)).join('');
}

// News as full-width sections stacked in reading order (CONFIG.NEWS_SECTIONS gives the order);
// each section's headlines run across columns, numbered left to right.
function newsPane(sites, now) {
  const order = (CONFIG.NEWS_SECTIONS || []).flatMap(([, names]) => names);
  const rank = (g) => { const i = order.indexOf(g.name); return i < 0 ? order.length : i; };
  const list = [...sites].sort((a, b) => rank(a) - rank(b));
  return `<div class="stack">${list.map((g) => newsCards(g, now, 'No headlines found.')).join('')}</div>`;
}

const TABS = [['weather', 'Weather'], ['markets', 'Markets'], ['news', 'News'], ['following', 'Following']];

export function buildPage(d) {
  const when = tzDateLine(d.builtAt);
  const now = d.builtAt;
  const h = tzParts(d.builtAt).hour;
  const hello = h < 12 ? 'Good morning.' : h < 17 ? 'Good afternoon.' : 'Good evening.';
  const panes = {
    weather: weatherBlock(d),
    markets: marketPanels(d),
    news: newsPane(d.sites, now),
    following: `<div class="stack">${d.topics.map((g) => newsCards(g, now, 'Nothing new.')).join('')}</div>`,
  };
  return `<header class="top"><div class="wrap">`
    + `<div class="date">${when.date} · updated ${when.time}</div>`
    + `<h1>${hello}</h1>${kpis(d)}</div></header>`
    + `<nav class="tabs"><div class="wrap tabs-in">`
    + TABS.map(([id, label]) => `<a href="#${id}" data-tab="${id}">${label}</a>`).join('')
    + `<button type="button" class="mode" data-mode-toggle>One page</button></div></nav>`
    + `<main class="wrap">`
    + TABS.map(([id, label]) => `<section id="${id}" class="pane" data-pane="${id}"><h2 class="pane-title">${label}</h2>${panes[id]}</section>`).join('')
    + `</main>`;
}

// Tabs or one page. The choice is remembered per device; the link's #tab opens that tab.
export const BRIEF_JS = `function initBrief(){
  var KEY='briefMode', tabs=[].slice.call(document.querySelectorAll('[data-tab]')),
      panes=[].slice.call(document.querySelectorAll('[data-pane]')), toggle=document.querySelector('[data-mode-toggle]');
  if(!tabs.length) return;
  var mode=localStorage.getItem(KEY)||'tabs';
  var current=(location.hash||'').slice(1); if(!panes.some(function(p){return p.id===current;})) current=tabs[0].getAttribute('data-tab');
  function render(){
    document.body.classList.toggle('one-page', mode==='page');
    toggle.textContent = mode==='page' ? 'Tabs' : 'One page';
    panes.forEach(function(p){ p.hidden = mode==='tabs' && p.id!==current; });
    tabs.forEach(function(t){ t.classList.toggle('on', mode==='tabs' && t.getAttribute('data-tab')===current); });
    pack();
  }
  tabs.forEach(function(t){ t.addEventListener('click', function(e){
    current=t.getAttribute('data-tab');
    if(mode==='tabs'){ e.preventDefault(); history.replaceState(null,'','#'+current); render(); window.scrollTo(0,0); }
  }); });
  toggle.addEventListener('click', function(){ mode = mode==='tabs' ? 'page' : 'tabs'; localStorage.setItem(KEY, mode); render(); });
  render();
  var t; window.addEventListener('resize', function(){ clearTimeout(t); t=setTimeout(pack, 120); });
}
// Ordered masonry: cards keep reading order, each goes into the currently shortest column.
function pack(){
  [].forEach.call(document.querySelectorAll('.flow'), function(flow){
    if(!flow.offsetWidth) return;
    if(!flow._cards) flow._cards=[].slice.call(flow.children);
    var n=Math.max(1, Math.floor((flow.offsetWidth+12)/(330+12)));
    if(flow._n===n) return; flow._n=n;
    flow.innerHTML=''; flow.classList.add('packed');
    var cols=[]; for(var i=0;i<n;i++){ var c=document.createElement('div'); c.className='col'; flow.appendChild(c); cols.push(c); }
    flow._cards.forEach(function(card){
      var short=cols[0]; cols.forEach(function(c){ if(c.offsetHeight<short.offsetHeight) short=c; });
      short.appendChild(card);
    });
  });
}`;

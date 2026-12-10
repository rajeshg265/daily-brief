// Data fetchers. Each takes a fetch-compatible function so the same code
// runs on Telegram Serverless (sdk fetch) and locally under Node (global fetch).
import {
  INDICES, AI_STOCKS, CRYPTO, CITIES, NEWS_SITES, SITE_SKIP, TOPICS, PER_SITE, PER_TOPIC,
} from './config.js';
import * as CONFIG from './config.js';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36';

async function getText(fetch, url, tries = 2) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' } });
      if (r.ok) return await r.text();
      last = new Error(`HTTP ${r.status}`);
      if (![429, 500, 502, 503, 504].includes(r.status)) break;
    } catch (e) {
      last = e;
    }
  }
  throw last;
}
const getJSON = async (fetch, url) => JSON.parse(await getText(fetch, url));

const num = (s) => {
  if (s == null || s === 'UNCH') return s === 'UNCH' ? 0 : null;
  const n = parseFloat(String(s).replace(/[,%+]/g, ''));
  return Number.isFinite(n) ? n : null;
};

// ---------- markets ----------

async function cnbcQuotes(fetch, syms) {
  const url = 'https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol?symbols='
    + encodeURIComponent(syms.join('|')) + '&requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json';
  const out = {};
  for (const q of (await getJSON(fetch, url)).FormattedQuoteResult.FormattedQuote) {
    if (q.last) out[q.symbol] = { last: q.last, lastNum: num(q.last), pct: num(q.change_pct), chg: num(q.change), time: q.last_time || '' };
  }
  return out;
}

const ymd = (ms) => new Date(ms).toISOString().slice(0, 10).replace(/-/g, '');

// After a market closes, CNBC resets "previous close" to today's close, so the day's
// change reads 0. Recompute it from the prior session's daily close.
async function fixStaleChange(fetch, sym, q) {
  const tradeDay = q.time.slice(0, 10).replace(/-/g, '');
  if (!/^\d{8}$/.test(tradeDay)) return;
  const url = `https://ts-api.cnbc.com/harmony/app/bars/${encodeURIComponent(sym)}/1D/`
    + `${ymd(Date.now() - 20 * 864e5)}000000/${ymd(Date.now() + 864e5)}235959/adjusted/EST5EDT.json`;
  const bars = (await getJSON(fetch, url)).barData.priceBars;
  const prior = bars.filter((b) => b.tradeTime.slice(0, 8) < tradeDay).pop();
  if (!prior) return;
  const prev = +prior.close;
  q.chg = q.lastNum - prev;
  q.pct = (q.lastNum / prev - 1) * 100;
}

export async function fetchQuotes(fetch) {
  const syms = [...INDICES, ...AI_STOCKS].map(([s]) => s);
  // Symbols with a "prefix:" are fetched by the private config's EXTRA_QUOTES[prefix].
  const extra = syms.filter((s) => s.includes(':'));
  const all = syms.filter((s) => !s.includes(':'));
  const out = await cnbcQuotes(fetch, all);
  const missing = all.filter((s) => !out[s]);
  if (missing.length) Object.assign(out, await cnbcQuotes(fetch, missing));
  await Promise.all([
    ...extra.map((s) => {
      const [prefix, code] = s.split(':');
      const fn = CONFIG.EXTRA_QUOTES && CONFIG.EXTRA_QUOTES[prefix];
      return fn ? fn(fetch, code, { getJSON, num }).then((q) => { out[s] = q; }, () => {}) : null;
    }),
    ...INDICES.map(([s]) => s)
      .filter((s) => out[s] && out[s].pct === 0 && out[s].chg === 0 && !s.includes(':'))
      .map((s) => fixStaleChange(fetch, s, out[s]).catch(() => {})),
  ]);
  return out;
}

export async function fetchFx(fetch) {
  // CNBC's INR= goes stale; Wise publishes hourly live rates.
  const pts = await getJSON(fetch, 'https://wise.com/rates/history+live?source=USD&target=INR&length=1&resolution=hourly&unit=day');
  const last = pts[pts.length - 1].value;
  const first = pts[0].value;
  return { last: last.toFixed(4), lastNum: last, chg: last - first, pct: (last / first - 1) * 100, time: pts[pts.length - 1].time };
}

export async function fetchCrypto(fetch) {
  const syms = JSON.stringify(CRYPTO.map(([s]) => s));
  const data = await getJSON(fetch, 'https://data-api.binance.vision/api/v3/ticker/24hr?symbols=' + encodeURIComponent(syms));
  const out = {};
  for (const d of data) {
    out[d.symbol] = { lastNum: +d.lastPrice, chg: +d.priceChange, pct: +d.priceChangePercent };
  }
  return out;
}

export async function fetchMetals(fetch) {
  // IBJA benchmark: gold per 10 g (24K = 999, 22K = 916), silver 999 per kg.
  const html = await getText(fetch, 'https://ibjarates.com/');
  const text = decodeEntities(html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ');
  const rows = [...text.matchAll(/(\d{2}\/\d{2}\/\d{4}) (\d{5,7}) (\d{5,7}) (\d{5,7}) (\d{4,7}) (\d{4,7}) (\d{5,7}) (\d{4,7})/g)].map((m) => m.slice(1));
  // The page lists the AM-session table, then the PM table.
  const tables = [];
  let cur = [];
  for (const r of rows) {
    if (cur.length && r[0] === cur[0][0]) { tables.push(cur); cur = []; }
    cur.push(r);
  }
  if (cur.length) tables.push(cur);
  if (!tables.length || tables[0].length < 2) throw new Error('IBJA table not found');
  const am = tables[0];
  const pm = tables[1] || [];
  const [use, session] = pm.length > 1 && pm[0][0] === am[0][0] ? [pm, 'PM'] : [am, 'AM'];
  const [today, prev] = use;
  const out = { asof: `${today[0]} ${session}` };
  for (const [key, col] of [['GOLD24', 1], ['GOLD22', 3], ['SILVER', 6]]) {
    const a = +today[col];
    const b = +prev[col];
    out[key] = { lastNum: a, chg: a - b, pct: (a / b - 1) * 100 };
  }
  return out;
}

// ---------- weather ----------

const WMO = {
  0: 'Clear', 1: 'Mostly clear', 2: 'Partly cloudy', 3: 'Overcast', 45: 'Fog', 48: 'Freezing fog',
  51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle', 56: 'Freezing drizzle', 57: 'Freezing drizzle',
  61: 'Light rain', 63: 'Rain', 65: 'Heavy rain', 66: 'Freezing rain', 67: 'Freezing rain',
  71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains', 80: 'Rain showers', 81: 'Rain showers',
  82: 'Heavy showers', 85: 'Snow showers', 86: 'Heavy snow showers', 95: 'Thunderstorms',
  96: 'Thunderstorms with hail', 99: 'Thunderstorms with hail',
};

export async function fetchWeather(fetch, city) {
  const [label, lat, lon, units, advise] = city;
  const f = units === 'F';
  const q = new URLSearchParams({
    latitude: lat, longitude: lon, timezone: 'auto', forecast_days: 1,
    current: 'temperature_2m,apparent_temperature,weather_code',
    hourly: 'temperature_2m,apparent_temperature,precipitation_probability,precipitation,snowfall,wind_speed_10m,weather_code',
    daily: 'temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code',
    temperature_unit: f ? 'fahrenheit' : 'celsius',
    wind_speed_unit: f ? 'mph' : 'kmh',
    precipitation_unit: f ? 'inch' : 'mm',
  });
  const d = await getJSON(fetch, 'https://api.open-meteo.com/v1/forecast?' + q);
  const h = d.hourly;
  const idx = h.time.map((t, i) => [Number(t.slice(11, 13)), i]).filter(([hr]) => hr >= 7 && hr <= 19).map(([, i]) => i);
  const day = (k) => idx.map((i) => h[k][i]).filter((v) => v != null);
  const w = {
    label, units, advise,
    now: d.current.temperature_2m,
    nowFeels: d.current.apparent_temperature,
    hi: d.daily.temperature_2m_max[0],
    lo: d.daily.temperature_2m_min[0],
    rainPct: d.daily.precipitation_probability_max[0] || 0,
    cond: WMO[d.daily.weather_code[0]] || '—',
    feelsMin: Math.min(...day('apparent_temperature')),
    feelsMax: Math.max(...day('apparent_temperature')),
    dayRainPct: Math.max(0, ...day('precipitation_probability')),
    dayPrecip: day('precipitation').reduce((a, b) => a + b, 0),
    daySnow: day('snowfall').reduce((a, b) => a + b, 0),
    windMax: Math.max(...day('wind_speed_10m')),
    codes: new Set(day('weather_code')),
  };
  if (advise) w.wear = whatToWear(w);
  return w;
}

export function whatToWear(w) {
  // Thresholds are in °F / inches / mph; metric readings are converted first.
  const metric = w.units === 'C';
  const toF = (t) => (metric ? t * 9 / 5 + 32 : t);
  const lo = toF(w.feelsMin);
  const hi = toF(w.feelsMax);
  const precipIn = metric ? w.dayPrecip / 25.4 : w.dayPrecip;
  const snowIn = metric ? w.daySnow / 2.54 : w.daySnow;
  const windMph = metric ? w.windMax / 1.609 : w.windMax;
  const show = (t) => `${Math.round(t)}°`;
  let base;
  if (lo < 15) base = 'Heavy winter coat, thermal layer, hat, gloves and scarf';
  else if (lo < 30) base = 'Winter coat, hat and gloves';
  else if (lo < 42) base = 'Warm coat over a sweater';
  else if (lo < 52) base = 'Jacket or a warm fleece';
  else if (lo < 62) base = 'Light jacket or long sleeves';
  else if (lo < 68) base = 'T-shirt, with a light layer for the morning';
  else if (lo < 75) base = 'T-shirt and light clothes';
  else base = 'Light, breathable clothes; stay hydrated';
  const extra = [];
  if (hi - lo >= 18) extra.push(`dress in layers (feels like ${show(w.feelsMin)} early, ${show(w.feelsMax)} at its warmest)`);
  const has = (...c) => c.some((x) => w.codes.has(x));
  const icy = has(56, 57, 66, 67);
  if (snowIn > 0.1 || has(71, 73, 75, 77, 85, 86) || icy) extra.push('waterproof boots with grip' + (icy ? ' — watch for ice' : ''));
  if (w.dayRainPct >= 50 || precipIn >= 0.05) extra.push('take an umbrella or rain jacket');
  else if (w.dayRainPct >= 30) extra.push(`a compact umbrella just in case (${Math.round(w.dayRainPct)}% chance of rain)`);
  if (windMph >= 20) extra.push(`windproof outer layer (gusty, up to ${Math.round(w.windMax)} ${metric ? 'km/h' : 'mph'})`);
  return base + (extra.length ? '; ' + extra.join('; ') : '') + '.';
}

// ---------- news ----------

export function decodeEntities(s) {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&(lsquo|rsquo|ldquo|rdquo|zwnj|zwj|ndash|mdash|hellip|bull|rsaquo|lsaquo);/g, (_, n) => NAMED[n])
    .replace(/&amp;/g, '&');
}
const NAMED = {
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', zwnj: '\u200c', zwj: '\u200d',
  ndash: '–', mdash: '—', hellip: '…', bull: '•', rsaquo: '›', lsaquo: '‹',
};

const tag = (block, name) => {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`));
  return m ? decodeEntities(m[1]).trim() : '';
};

export function parseRss(xml, { skip = null, must = null } = {}) {
  const items = [];
  const seen = new Set();
  for (const m of xml.matchAll(/<item[\s>][\s\S]*?<\/item>/g)) {
    const b = m[0];
    let title = tag(b, 'title');
    const link = tag(b, 'link');
    let src = '';
    const sm = title.match(/^(.*) - ([^-]+)$/);
    if (link.includes('news.google.com') && sm) { title = sm[1].trim(); src = sm[2].trim(); }
    if (!title || !link.startsWith('https://')) continue;
    if (skip && (skip.test(title) || skip.test(src))) continue;
    if (must && !must.test(title)) continue;
    const key = title.toLowerCase().replace(/\W+/g, '').slice(0, 60);
    if (seen.has(key)) continue;
    seen.add(key);
    const pd = tag(b, 'pubDate');
    const when = pd ? Date.parse(pd) : NaN;
    items.push({ title, link, src, when: Number.isFinite(when) ? when : null });
  }
  return items;
}

const newestFirst = (a, b) => (b.when || 0) - (a.when || 0);

export async function fetchSite(fetch, site) {
  const [name, kind, url] = site;
  const body = await getText(fetch, url);
  // Site-specific readers live in the private config (CONFIG.PARSERS), keyed by kind.
  const parser = CONFIG.PARSERS && CONFIG.PARSERS[kind];
  if (parser) return parser(body, { site, limit: site[4] || PER_SITE, skip: SITE_SKIP[name] || null, decodeEntities, CONFIG });
  let items = parseRss(body, { skip: SITE_SKIP[name] || null });
  if (url.includes('news.google.com/rss/search')) items = items.sort(newestFirst);
  return items.slice(0, PER_SITE);
}

export async function fetchTopic(fetch, topic) {
  const [, url, skip, must] = topic;
  return parseRss(await getText(fetch, url), { skip, must }).sort(newestFirst).slice(0, PER_TOPIC);
}

// ---------- everything ----------

const settle = (p) => p.then((value) => ({ value }), (e) => ({ error: String(e && e.message || e) }));

export async function gatherAll(fetch) {
  // Google News answers 429 when hit in parallel, so its requests go one at a time.
  const isGoogle = (u) => u.includes('news.google.com');
  const googleJobs = [];
  const runGoogleSequentially = async () => {
    const results = [];
    for (const job of googleJobs) results.push(await settle(job()));
    return results;
  };
  const siteResults = NEWS_SITES.map((s) => (isGoogle(s[2]) ? (googleJobs.push(() => fetchSite(fetch, s)), null) : settle(fetchSite(fetch, s))));
  const topicStart = googleJobs.length;
  TOPICS.forEach((t) => googleJobs.push(() => fetchTopic(fetch, t)));

  const [quotes, fx, crypto, metals, weather, googleResults, ...others] = await Promise.all([
    settle(fetchQuotes(fetch)),
    settle(fetchFx(fetch)),
    settle(fetchCrypto(fetch)),
    settle(fetchMetals(fetch)),
    Promise.all(CITIES.map((c) => settle(fetchWeather(fetch, c)))),
    runGoogleSequentially(),
    ...siteResults.filter(Boolean),
  ]);
  let gi = 0;
  let oi = 0;
  const sites = NEWS_SITES.map((s, i) => ({ name: s[0], home: s[3], ...(siteResults[i] === null ? googleResults[gi++] : others[oi++]) }));
  const topics = TOPICS.map((t, i) => ({ name: t[0], ...googleResults[topicStart + i] }));
  return { builtAt: Date.now(), quotes, fx, crypto, metals, weather, sites, topics };
}

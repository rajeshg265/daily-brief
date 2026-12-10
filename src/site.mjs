// Builds out/site/index.html: the full brief, AES-GCM encrypted with PAGE_KEY.
// The page decrypts itself in the browser with the key from the link's #k=… part
// (the part after # is never sent to any server) and remembers it on that device.
import { webcrypto as crypto } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = (s) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');

export const SITE_URL = 'https://rajeshg265.github.io/daily-brief/';
export const pageLink = (key) => `${SITE_URL}#k=${key}`;

import { BRIEF_JS } from './lib/page.js';

export async function writeSite(pageHtml, title, key) {
  const raw = fromB64url(key);
  if (raw.length !== 32) throw new Error('PAGE_KEY must be 32 bytes');
  const k = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, new TextEncoder().encode(pageHtml));
  const css = readFileSync(new URL('./page.css', import.meta.url), 'utf8');
  const payload = JSON.stringify({ iv: b64url(iv), ct: b64url(ct) });
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<meta http-equiv="cache-control" content="no-cache">
<title>${title}</title>
<style>${css}
#status{padding:48px 24px;text-align:center;color:var(--soft)}
</style></head><body>
<div id="status">Opening your brief…</div>
<div id="app"></div>
<script id="payload" type="application/json">${payload}</script>
<script>
${BRIEF_JS}
(async function () {
  var status = document.getElementById('status');
  function fromB64url(s) {
    s = s.replace(/-/g, '+').replace(/_/g, '/');
    var bin = atob(s), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  var m = location.hash.match(/k=([A-Za-z0-9_-]+)/);
  var key = m ? m[1] : localStorage.getItem('briefKey');
  if (m) { localStorage.setItem('briefKey', key); history.replaceState(null, '', location.pathname); }
  if (!key) { status.textContent = 'Open this page from the “Open in browser” button in the Daily brief bot.'; return; }
  try {
    var p = JSON.parse(document.getElementById('payload').textContent);
    var k = await crypto.subtle.importKey('raw', fromB64url(key), 'AES-GCM', false, ['decrypt']);
    var pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64url(p.iv) }, k, fromB64url(p.ct));
    document.getElementById('app').innerHTML = new TextDecoder().decode(pt);
    status.style.display = 'none';
    initBrief();
  } catch (e) {
    localStorage.removeItem('briefKey');
    status.textContent = 'This link has expired. Use the latest “Open in browser” button in the Daily brief bot.';
  }
})();
</script>
</body></html>`;
  mkdirSync(new URL('../out/site/', import.meta.url), { recursive: true });
  writeFileSync(new URL('../out/site/index.html', import.meta.url), html);
}

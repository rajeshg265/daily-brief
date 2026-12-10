// Daily brief Telegram bot, run by GitHub Actions.
//   node src/bot.mjs poll      answer /start, /brief and Refresh taps waiting in Telegram
//   node src/bot.mjs morning   send the morning brief if it is the morning window locally
//   node src/bot.mjs send      send the brief now (manual run from the GitHub app)
//
// Env: BOT_TOKEN (secret). The owner's Telegram ids live in state/owner.json,
// which the workflow keeps in the Actions cache (never in the public repo).
// Logs in a public repo are public, so this file never prints message contents.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { gatherAll } from './lib/sources.js';
import { buildMessages } from './lib/message.js';
import { buildPage } from './lib/page.js';
import { tzParts, tzDateLine } from './lib/format.js';
import { writeSite, pageLink } from './site.mjs';

const TOKEN = (process.env.BOT_TOKEN || '').trim();
if (!TOKEN) { console.error('BOT_TOKEN is not set'); process.exit(1); }
const API = `https://api.telegram.org/bot${TOKEN}`;
const OWNER_FILE = new URL('../state/owner.json', import.meta.url);
const OUTBOX = new URL('../out/outbox.json', import.meta.url);
const PAGE_KEY = (process.env.PAGE_KEY || '').trim();

// Retry network failures (GitHub runners occasionally get a connection reset).
async function post(url, init, tries = 4) {
  for (let i = 1; ; i++) {
    try { return await fetch(url, init); } catch (e) {
      if (i >= tries) throw e;
      await new Promise((r) => setTimeout(r, 1500 * i));
    }
  }
}

async function tg(method, params) {
  const r = await post(`${API}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params),
  });
  const j = await r.json();
  if (!j.ok) { const e = new Error(`${method}: ${j.description}`); e.description = j.description; throw e; }
  return j.result;
}

function loadOwner() {
  return existsSync(OWNER_FILE) ? JSON.parse(readFileSync(OWNER_FILE, 'utf8')) : null;
}
function saveOwner(o) {
  mkdirSync(new URL('../state/', import.meta.url), { recursive: true });
  writeFileSync(OWNER_FILE, JSON.stringify(o));
}

const KEYBOARD = { inline_keyboard: [[{ text: '🔄 Refresh', callback_data: 'refresh' }]] };

// Builds the brief and queues it in out/ (messages + encrypted web page). The workflow
// publishes the page first, then runs `flush`, so the browser button never opens an old page.
async function deliver(chatId) {
  let parts, keyboard = KEYBOARD;
  try {
    const d = await gatherAll(fetch);
    if (PAGE_KEY) {
      // Just the link: the whole brief lives on the page.
      const when = tzDateLine(d.builtAt);
      const link = pageLink(PAGE_KEY);
      await writeSite(buildPage(d), `Daily brief · ${when.short}`, PAGE_KEY);
      parts = [`<b>☀️ Daily brief · ${when.short}</b>\nUpdated ${when.time}\n\n<a href="${link}">Open today’s brief</a>`];
      keyboard = { inline_keyboard: [[{ text: '🌐 Open brief', url: link }, { text: '🔄 Refresh', callback_data: 'refresh' }]] };
    } else {
      parts = buildMessages(d);
    }
  } catch (e) {
    console.error('build failed:', e.message);
    await tg('sendMessage', { chat_id: chatId, text: '⚠️ Couldn’t build the brief just now. Tap Refresh to try again.', reply_markup: KEYBOARD });
    return;
  }
  const box = existsSync(OUTBOX) ? JSON.parse(readFileSync(OUTBOX, 'utf8')) : [];
  box.push({ chatId, parts, keyboard });
  mkdirSync(new URL('../out/', import.meta.url), { recursive: true });
  writeFileSync(OUTBOX, JSON.stringify(box));
}

async function flush() {
  if (!existsSync(OUTBOX)) { console.log('nothing to send'); return; }
  for (const { chatId, parts, keyboard } of JSON.parse(readFileSync(OUTBOX, 'utf8'))) {
    for (let i = 0; i < parts.length; i++) {
      await tg('sendMessage', {
        chat_id: chatId, text: parts[i], parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        disable_notification: i > 0, // one notification per brief
        ...(i === parts.length - 1 ? { reply_markup: keyboard } : {}),
      });
    }
  }
  console.log('sent');
}

async function poll() {
  const updates = await tg('getUpdates', { timeout: 0, allowed_updates: ['message', 'callback_query'] });
  if (!updates.length) {
    const me = await tg('getMe', {});
    const wh = await tg('getWebhookInfo', {});
    console.log(`no updates (bot @${me.username}; webhook ${wh.url ? 'SET' : 'none'}; pending ${wh.pending_update_count})`);
    return;
  }
  // Acknowledge everything first so a failure later never replays old requests.
  await tg('getUpdates', { offset: updates[updates.length - 1].update_id + 1, timeout: 0 });

  let owner = loadOwner();
  const wants = new Map(); // chatId -> null: one brief per chat per run
  const clears = new Map(); // chatId -> id of the /clear message
  for (const u of updates) {
    if (u.message && u.message.chat.type === 'private' && u.message.from) {
      const m = u.message;
      if (!owner) { owner = { userId: m.from.id, chatId: m.chat.id }; saveOwner(owner); console.log('owner set'); }
      if (m.from.id !== owner.userId) { await tg('sendMessage', { chat_id: m.chat.id, text: 'This is a private bot.' }).catch(() => {}); continue; }
      const t = (m.text || '').trim().toLowerCase();
      if (t.startsWith('/start')) {
        await tg('sendMessage', { chat_id: m.chat.id, text: 'Hi! Your brief arrives every morning.\nSend /brief or tap Refresh for the latest, /clear to empty the chat (replies take a few minutes).' });
        wants.set(m.chat.id, null);
      } else if (t.startsWith('/brief') || t === 'brief') {
        wants.set(m.chat.id, null);
      } else if (t.startsWith('/clear') || t === 'clear') {
        wants.delete(m.chat.id); // a brief asked for before /clear would be wiped anyway
        clears.set(m.chat.id, m.message_id);
      } else {
        await tg('sendMessage', { chat_id: m.chat.id, text: 'Send /brief for the latest brief, or /clear to empty this chat.' });
      }
    } else if (u.callback_query) {
      const cq = u.callback_query;
      const ok = owner && cq.from.id === owner.userId && cq.message;
      await tg('answerCallbackQuery', { callback_query_id: cq.id, text: ok ? 'Refreshing…' : 'This is a private bot.' }).catch(() => {});
      if (ok && cq.data === 'refresh') wants.set(cq.message.chat.id, null);
    }
  }
  for (const [chatId, lastId] of clears) await clearChat(chatId, lastId);
  if (clears.size || updates.some((u) => u.message?.text?.startsWith('/start'))) await setCommands();
  for (const [chatId] of wants) {
    // Let the owner know a fresh brief is on its way.
    await tg('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {});
    await deliver(chatId);
  }
  console.log(`handled ${updates.length} update(s), queued ${wants.size} brief(s)`);
}

// Deletes the chat's messages up to lastId. Telegram lets a bot delete both sides of a
// private chat, but only messages from the last 48 hours; older ones are skipped.
async function clearChat(chatId, lastId) {
  let deleted = 0;
  for (let hi = lastId; hi > Math.max(0, lastId - 1000); hi -= 100) {
    const ids = [];
    for (let id = hi; id > Math.max(0, hi - 100); id--) ids.push(id);
    try { await tg('deleteMessages', { chat_id: chatId, message_ids: ids }); deleted += ids.length; } catch {
      // A batch can fail as a whole (e.g. some too old); fall back to one at a time,
      // and stop once a whole batch is beyond reach.
      let n = 0;
      for (const id of ids) await tg('deleteMessage', { chat_id: chatId, message_id: id }).then(() => n++, () => {});
      deleted += n;
      if (!n) break;
    }
  }
  console.log('chat cleared');
}

async function setCommands() {
  await tg('setMyCommands', { commands: [
    { command: 'brief', description: 'Get the latest brief' },
    { command: 'clear', description: 'Empty this chat (last 48 hours)' },
  ] }).catch(() => {});
}

async function morning(force = false) {
  const ny = tzParts(Date.now());
  const today = `${ny.year}-${ny.month + 1}-${ny.day}`;
  const owner = loadOwner();
  if (!owner) { console.log('no owner yet: send /start to the bot'); return; }
  if (!force) {
    // Two scheduled runs an hour apart cover daylight saving; GitHub may start them late, so
    // accept a 3-hour window from 6:00 local and send at most once per local day.
    const mins = ny.hour * 60 + ny.minute;
    if (mins < 6 * 60 || mins >= 9 * 60) { console.log('outside the morning window; skipping'); return; }
    if (owner.lastMorning === today) { console.log('already sent today; skipping'); return; }
  }
  await deliver(owner.chatId);
  if (!force) saveOwner({ ...owner, lastMorning: today });
  console.log('morning brief queued');
}

const mode = process.argv[2];
if (mode === 'poll') await poll();
else if (mode === 'morning') await morning(false);
else if (mode === 'send') await morning(true);
else if (mode === 'flush') await flush();
else if (mode === 'clear') {
  // Empty the owner's chat: post a marker to learn the newest message id, then delete back from it.
  const owner = loadOwner();
  if (!owner) { console.log('no owner yet'); } else {
    const marker = await tg('sendMessage', { chat_id: owner.chatId, text: '🧹', disable_notification: true });
    await clearChat(owner.chatId, marker.message_id);
  }
}
else { console.error('usage: bot.mjs poll|morning|send|flush|clear'); process.exit(2); }

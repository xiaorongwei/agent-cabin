// The cabin itself: receives notifications, keeps the state, serves the window. Listens on this computer only.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createState } from './state.mjs';
import { createUsage, normalizeClaudeLimits, viewLimits } from './usage.mjs';
import { createModels } from './models.mjs';
import { createDesk } from './desk.mjs';
import { SIZES, startPet } from './pet.mjs';
import { openWindow } from './window.mjs';
import { createUpdater } from './update.mjs';
import { createAsker } from './ask.mjs';
import { LOW, lowQuota } from '../public/words.js';

export const PORT = 4777;
const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const FILES = {
  '/': ['index.html', 'text/html'], '/style.css': ['style.css', 'text/css'], '/app.js': ['app.js', 'text/javascript'],
  '/characters.js': ['characters.js', 'text/javascript'], '/icon.svg': ['icon.svg', 'image/svg+xml'], '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'],
  '/words.js': ['words.js', 'text/javascript'],
};
const SECURITY = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store',
};
const MAX_BODY = 64 * 1024;
const AUTO_REVIEWERS = new Set(['auto_review', 'guardian_subagent']); // the second is its older name
const CLOSE_AFTER = 60_000; // without the tray icon nobody could stop us, so stop a minute after the last window closes
const LOOK_EVERY = 6 * 3600_000, LOOK_AGAIN = 30 * 60_000; // for a new version; the second is after a failed try
const ASK_EVERY = 10 * 60_000, ASK_AGAIN = 30 * 60_000, SIGN_IN = 10 * 60_000; // for what is left of a plan; the last is how long we watch for you to sign in
const LOOK_AWAY = 1500; // switching between windows does not count as leaving

export function defaultHistoryFile(env = process.env) {
  return env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Nvidia Corporation', 'Personal AI Router', 'workloads-history.json') : null;
}

export async function startCabin({ home = homedir(), port = PORT, models = createModels({ historyFile: defaultHistoryFile() }), makePet = null, open = openWindow, asker = null, updater = null, restart = () => {}, autoClose = false, onClose = () => {}, tick = 3000 } = {}) {
  const dataDir = join(home, '.agent-cabin', 'data');
  const dataFile = join(dataDir, 'state.json');
  let saved = null;
  try { saved = JSON.parse(readFileSync(dataFile, 'utf8')); } catch { /* first run, or unreadable: start empty */ }

  const state = createState({ saved });
  const usage = createUsage({ home });
  const pinned = new Set(Array.isArray(saved?.pinned) ? saved.pinned.filter((p) => typeof p === 'string') : []);
  const desk = createDesk();
  let pet = null, petOn = saved?.desk !== false, petBroken = false; // the characters that walk out onto the desktop
  let claudeLimits = Array.isArray(saved?.claudeLimits?.windows) ? saved.claudeLimits : null;
  let codexAsked = Array.isArray(saved?.codexAsked?.windows) ? saved.codexAsked : null, codexLimits = codexAsked;
  const asking = Object.fromEntries(['claude', 'codex'].map((who) => [who, { on: saved?.ask?.[who] === true, state: 'idle', next: 0, signInUntil: 0, busy: false }])); // only after you agreed
  const tokens = new Map();
  const windows = new Map(); // open windows -> their id
  const looking = new Set(); // ids of the windows you can see right now
  const boot = String(Date.now()); // a window from before a restart reloads itself
  let heard = new Map(), muted = saved?.muted === true, lastLook = 0;
  const quotaWarned = new Set(Array.isArray(saved?.quotaWarned) ? saved.quotaWarned : []);
  let petSize = SIZES.includes(saved?.petSize) ? saved.petSize : SIZES[1];
  let update = null, applying = null, endAfter = false; // a newer version on GitHub, and putting it in place
  let autoLook = saved?.autoLook !== false, nextLook = 0, skipped = saved?.skipped ?? null, told = saved?.told ?? null;
  let lastSent = '', saveTimer = null, closeTimer = null, closed = false;

  function view(now = Date.now()) {
    const { sessions } = state.snapshot(now);
    return {
      sessions: sessions.map(({ transcript, ...s }) => ({ ...s, tokens: tokens.get(s.id) ?? null })),
      usage: { claude: viewLimits(claudeLimits, now), codex: viewLimits(codexLimits, now) },
      models: models.view(now, [...pinned]),
      asked: state.asked().slice(-14),
      desk: !makePet || petBroken ? 'none' : petOn ? 'on' : 'off',
      ask: asker && Object.fromEntries(Object.entries(asking).map(([who, a]) => [who, { on: a.on, state: a.busy && a.state === 'idle' ? 'asking' : a.state }])),
      muted, boot, version: updater?.version ?? null,
      update: update && { ...update, skipped: update.version === skipped },
    };
  }
  function openPet() {
    if (!makePet || pet) return;
    petBroken = false;
    pet = makePet({
      size: petSize,
      onSeen: (id) => { if (state.markSeen(id)) changed(); },
      onOpen: () => open(`http://127.0.0.1:${server.address().port}/`),
      onSwitch: (on) => { petOn = on; changed(); },
      onSize: (size) => { if (SIZES.includes(size)) { petSize = size; changed(); } },
      onUpdate: () => open(`http://127.0.0.1:${server.address().port}/#update`),
      onLook: (on) => { autoLook = on; changed(); if (on && updater) lookForUpdate(Date.now()); },
      onQuit: () => close(),
      onGone: () => { pet = null; petBroken = true; broadcast(); waitToClose(); }, // the window goes back to Windows notifications
    });
    if (!pet) petBroken = true;
  }
  function closePet() {
    pet?.close();
    pet = null;
  }
  function updateDesk(now = Date.now()) {
    if (looking.size) lastLook = now;
    const people = desk.view(state.snapshot(now).sessions, now, { indoors: now - lastLook < LOOK_AWAY });
    const limits = { claude: viewLimits(claudeLimits, now), codex: viewLimits(codexLimits, now) };
    pet?.show(petOn ? people.map((p) => ({ ...p, tokens: tokens.get(p.id) ?? null })) : [], petOn, limits, { version: update?.version ?? null, look: updater ? autoLook : null });
    const caller = people.find((p) => p.calls > (heard.get(p.id) ?? 0));
    heard = new Map(people.map((p) => [p.id, p.calls]));
    if (caller && !muted && !windows.size) pet?.call(petOn ? null : caller); // an open window makes its own sound
    for (const [who, u] of Object.entries(limits)) {
      for (const w of u?.windows ?? []) {
        const key = `${who}|${w.label}|${w.resetsAt}`;
        if (w.state !== 'ok' || w.left >= LOW || quotaWarned.has(key)) continue;
        quotaWarned.add(key);
        saveTimer ??= setTimeout(saveNow, 1000);
        if (!muted && !windows.size) pet?.call(lowQuota(who, w)); // an open window says it itself
      }
    }
  }
  function broadcast() {
    const text = JSON.stringify(view());
    if (text === lastSent) return;
    lastSent = text;
    for (const res of windows.keys()) res.write(`data: ${text}\n\n`);
  }
  function saveNow() {
    clearTimeout(saveTimer);
    saveTimer = null;
    try {
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(`${dataFile}.tmp`, JSON.stringify({ ...state.save(), pinned: [...pinned], claudeLimits, desk: petOn, muted, petSize, quotaWarned: [...quotaWarned].slice(-20), autoLook, skipped, told, codexAsked, ask: { claude: asking.claude.on, codex: asking.codex.on } }));
      renameSync(`${dataFile}.tmp`, dataFile);
    } catch (e) { console.error('存檔失敗：', e.message); }
  }
  function changed() {
    saveTimer ??= setTimeout(saveNow, 1000);
    broadcast();
    updateDesk();
  }

  const newest = (a, b) => (!a || (b && b.at > a.at) ? b : a);
  async function ask(who) {
    const a = asking[who];
    if (!asker || !a.on || a.busy || Date.now() < a.next) return;
    a.busy = true;
    const r = await asker.read(who);
    a.busy = false;
    if (closed || !a.on) return;
    a.state = r.state;
    a.next = Date.now() + (r.state === 'ok' ? ASK_EVERY : Date.now() < a.signInUntil ? 8000 : ASK_AGAIN);
    if (r.state === 'old') a.on = false; // asking an old version costs a little of your plan every time
    if (r.limits && who === 'claude') claudeLimits = r.limits;
    if (r.limits && who === 'codex') codexLimits = newest(codexLimits, codexAsked = r.limits);
    changed();
  }
  function openOfficial(what, who) {
    if (!asker || !Object.hasOwn(asking, who) || !asker[what](who)) return false;
    asking[who].signInUntil = Date.now() + SIGN_IN;
    asking[who].next = Date.now() + 8000;
    return true;
  }
  async function lookForUpdate(now) {
    nextLook = now + LOOK_AGAIN;
    let found;
    try { found = await updater.look(); } catch { return; } // offline: try again later
    nextLook = now + LOOK_EVERY;
    if (closed || applying || found?.version === update?.version) return;
    update = found && { ...found, state: 'new', error: null };
    if (update && update.version !== told) {
      told = update.version;
      if (!muted && !windows.size) pet?.call({ name: '小屋有新版', text: `${update.version}${update.news[0] ? `：${update.news[0]}` : ''}` });
    }
    changed();
  }
  async function putInPlace() {
    let error = null;
    try { await (applying = updater.apply()); } catch (e) { error = e; }
    applying = null;
    if (!error) return close(!endAfter);
    console.error('更新失敗：', error.message, error.cause ?? '');
    update = { ...update, state: 'failed', error: error.message };
    changed();
    if (endAfter) close();
  }

  const actions = {
    '/event': async (b) => {
      // Codex reports every approval before it decides who answers it, so look up whether that is you.
      const ask = b?.source === 'codex' && b.event === 'PermissionRequest';
      const auto = ask && AUTO_REVIEWERS.has(await usage.codexReviewer(b.transcript));
      return state.apply(b && { ...b, auto });
    },
    '/limits': (b) => {
      const l = normalizeClaudeLimits(b?.rate_limits, Date.now());
      if (l) claudeLimits = l;
      return Boolean(l);
    },
    '/ask': (b) => {
      if (!asker || !Object.hasOwn(asking, b?.who)) return false;
      Object.assign(asking[b.who], { on: b.on === true, state: 'idle', next: 0 });
      ask(b.who);
      return true;
    },
    '/signin': (b) => openOfficial('login', b?.who),
    '/install': (b) => openOfficial('install', b?.who),
    '/seen': (b) => state.markSeen(b?.id),
    '/home': (b) => state.sendHome(b?.id),
    '/rename': (b) => state.rename(b?.id, b?.name),
    '/desk': (b) => {
      petOn = b?.on === true;
      openPet();
      return true;
    },
    '/update': () => {
      if (!update || applying) return false;
      update = { ...update, state: 'working', error: null };
      putInPlace();
      return true;
    },
    '/skip': (b) => {
      if (!update || b?.version !== update.version) return false;
      skipped = update.version;
      return true;
    },
    '/mute': (b) => { muted = b?.on === true; return true; },
    '/visible': (b) => {
      if (![...windows.values()].includes(b?.w)) return false;
      if (b.on === true) looking.add(b.w); else looking.delete(b.w);
      return true;
    },
    '/pin': (b) => {
      if (typeof b?.name !== 'string' || !b.name || b.name.length > 200) return false;
      if (b.on) pinned.add(b.name); else pinned.delete(b.name);
      return true;
    },
  };

  function reply(res, code, body) {
    res.writeHead(code, { 'content-type': 'application/json', ...SECURITY });
    res.end(JSON.stringify(body));
  }

  const server = createServer(async (req, res) => {
    const own = [`127.0.0.1:${server.address().port}`, `localhost:${server.address().port}`];
    if (!own.includes(req.headers.host)) return reply(res, 403, { error: 'host' });
    const path = req.url.split('?')[0];

    if (req.method === 'GET') {
      if (path === '/health') return reply(res, 200, { app: 'agent-cabin' });
      if (path === '/stream') {
        res.writeHead(200, { 'content-type': 'text/event-stream', ...SECURITY });
        res.write(`data: ${JSON.stringify(view())}\n\n`);
        const id = (new URL(req.url, 'http://cabin').searchParams.get('w') ?? '').slice(0, 64) || `window ${Math.random()}`;
        windows.set(res, id);
        clearTimeout(closeTimer);
        res.on('close', () => { windows.delete(res); looking.delete(id); if (!windows.size) waitToClose(); });
        return;
      }
      const file = Object.hasOwn(FILES, path) ? FILES[path] : null;
      if (!file) return reply(res, 404, { error: 'not found' });
      try {
        const body = await readFile(join(PUBLIC, file[0]));
        res.writeHead(200, { 'content-type': `${file[1]}; charset=utf-8`, ...SECURITY });
        res.end(body);
      } catch { reply(res, 404, { error: 'not found' }); }
      return;
    }

    // Other web pages cannot send this header without permission we never give.
    const { origin } = req.headers;
    if (req.method !== 'POST' || !Object.hasOwn(actions, path)) return reply(res, 404, { error: 'not found' });
    if (req.headers['x-agent-cabin'] !== '1' || (origin && !own.includes(origin.replace(/^http:\/\//, '')))) return reply(res, 403, { error: 'origin' });
    const parts = [];
    let size = 0;
    try {
      for await (const part of req) {
        size += part.length;
        if (size > MAX_BODY) { reply(res, 413, { error: 'too big' }); req.destroy(); return; }
        parts.push(part);
      }
      const ok = await actions[path](JSON.parse(Buffer.concat(parts).toString('utf8')));
      if (ok) changed();
      reply(res, 200, { ok: Boolean(ok) });
    } catch { if (!res.headersSent) reply(res, 400, { error: 'bad request' }); }
  });

  let polling = false, count = 0;
  async function refresh() {
    if (polling || closed) return;
    polling = true;
    try {
      const now = Date.now();
      if (updater && autoLook && now >= nextLook) lookForUpdate(now);
      for (const who of Object.keys(asking)) ask(who);
      await models.poll(now);
      if (count++ % 4 === 0) {
        codexLimits = newest(await usage.codexLimits(), codexAsked);
        const list = state.snapshot(now).sessions.slice(0, 20);
        for (const s of list) tokens.set(s.id, await usage.sessionTokens(s));
        for (const id of tokens.keys()) if (!list.some((s) => s.id === id)) tokens.delete(id);
      }
      if (!closed) broadcast();
    } catch (e) { console.error('更新失敗：', e.message); } finally { polling = false; }
  }

  function waitToClose() {
    if (!autoClose || closed || windows.size || pet) return;
    clearTimeout(closeTimer);
    closeTimer = setTimeout(close, CLOSE_AFTER);
  }
  async function close(again = false) {
    if (closed) return;
    if (applying) { endAfter = true; return; } // never stop halfway through an update
    closed = true;
    clearInterval(timer);
    clearInterval(deskTimer);
    closePet();
    clearTimeout(closeTimer);
    saveNow();
    for (const res of windows.keys()) res.end();
    await new Promise((r) => { server.close(r); server.closeAllConnections(); });
    if (again) restart();
    onClose();
  }

  await new Promise((ok, fail) => { server.once('error', fail); server.listen(port, '127.0.0.1', ok); });
  const timer = setInterval(refresh, tick);
  const deskTimer = setInterval(updateDesk, 1000);
  openPet();
  updateDesk();
  refresh();
  waitToClose();
  return { port: server.address().port, close: () => close(), refresh, view };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const again = () => spawn(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'launch.mjs'), '--no-window'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    const cabin = await startCabin({ makePet: startPet, asker: createAsker(), updater: createUpdater(), restart: again, autoClose: !process.argv.includes('--keep'), onClose: () => process.exit(0) });
    console.log(`小屋開著：http://127.0.0.1:${cabin.port}`);
    for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, cabin.close);
  } catch (e) {
    console.error(e.code === 'EADDRINUSE' ? `連接埠 ${PORT} 已經有人用了，小屋可能已經開著。` : e.message);
    process.exit(1);
  }
}

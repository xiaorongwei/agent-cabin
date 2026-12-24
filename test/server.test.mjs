import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startCabin } from '../src/server.mjs';
import { PET_COMMAND, dress, toLine } from '../src/pet.mjs';

const noModels = { poll: async () => {}, view: () => ({ status: 'offline', viaRouter: false, shown: [], dorm: [] }) };
async function cabin(t, home = mkdtempSync(join(tmpdir(), 'cabin-')), extra = {}) {
  const c = await startCabin({ home, port: 0, models: noModels, tick: 60_000, ...extra });
  t.after(async () => { await c.close(); rmSync(home, { recursive: true, force: true }); });
  return { ...c, home };
}
function call(port, { method = 'POST', path = '/event', headers = {}, body = '' }) {
  return new Promise((ok, fail) => {
    const r = request({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let text = '';
      res.on('data', (d) => { text += d; }).on('end', () => ok({ status: res.statusCode, text, headers: res.headers }));
    });
    r.on('error', fail);
    r.end(body);
  });
}
const mine = { 'x-agent-cabin': '1' };
const event = (extra = {}) => JSON.stringify({ source: 'claude', session: 's1', cwd: 'C:\\thesis', event: 'UserPromptSubmit', at: Date.now(), ...extra });

test('收到通知後角色出現；畫面拿不到紀錄檔的位置', async (t) => {
  const c = await cabin(t);
  assert.equal((await call(c.port, { headers: mine, body: event({ transcript: 'C:\\x\\y.jsonl' }) })).status, 200);
  const [s] = c.view().sessions;
  assert.equal(s.name, 'thesis');
  assert.equal('transcript' in s, false);
});

test('其他網頁送來的一律拒絕', async (t) => {
  const c = await cabin(t);
  const cases = [
    {},
    { ...mine, origin: 'https://evil.example' },
    { ...mine, origin: 'null' },
    { ...mine, host: 'evil.example:4777' },
    { ...mine, host: 'evil.example', origin: `http://127.0.0.1:${c.port}` },
  ];
  for (const headers of cases) assert.equal((await call(c.port, { headers, body: event() })).status, 403, JSON.stringify(headers));
  assert.equal((await call(c.port, { method: 'GET', path: '/stream', headers: { host: 'evil.example' } })).status, 403);
  const pre = await call(c.port, { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' } });
  assert.equal(pre.headers['access-control-allow-origin'], undefined);
  assert.equal(c.view().sessions.length, 0);
});

test('壞掉或太大的內容不會讓小屋當掉', async (t) => {
  const c = await cabin(t);
  assert.equal((await call(c.port, { headers: mine, body: '{oops' })).status, 400);
  assert.equal((await call(c.port, { headers: mine, body: 'null' })).status, 200);
  const big = await call(c.port, { headers: mine, body: 'x'.repeat(200_000) }).catch(() => ({ status: 413 }));
  assert.equal(big.status, 413);
  for (const path of ['/../package.json', '/%2e%2e/package.json', '/constructor', '/server.mjs']) assert.equal((await call(c.port, { method: 'GET', path })).status, 404, path);
  assert.equal((await call(c.port, { headers: mine, body: event() })).status, 200);
});

test('Codex 要審核：自動審核不舉手，要你審或看不出來就舉手', async (t) => {
  const c = await cabin(t);
  const dir = join(c.home, '.codex', 'sessions');
  mkdirSync(dir, { recursive: true });
  const ask = async (session, reviewer, extra) => {
    const transcript = join(dir, `${session}.jsonl`);
    if (reviewer) writeFileSync(transcript, JSON.stringify({ type: 'turn_context', payload: { approvals_reviewer: reviewer } }) + '\n');
    await call(c.port, { headers: mine, body: event({ source: 'codex', session, event: 'PermissionRequest', tool: 'Bash', transcript, ...extra }) });
    return c.view().sessions.find((s) => s.session === session).status;
  };
  assert.equal(await ask('auto', 'auto_review'), 'working');
  assert.equal(await ask('me', 'user'), 'waiting');
  assert.equal(await ask('unknown', null), 'waiting');
  assert.equal(await ask('claims', 'user', { auto: true }), 'waiting');
});

test('名字、釘選和額度，關掉再開還在', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'cabin-'));
  const a = await startCabin({ home, port: 0, models: noModels, tick: 60_000 });
  await call(a.port, { headers: mine, body: event() });
  await call(a.port, { headers: mine, path: '/rename', body: JSON.stringify({ id: 'claude:s1', name: '論文' }) });
  await call(a.port, { headers: mine, path: '/limits', body: JSON.stringify({ rate_limits: { five_hour: { used_percentage: 31, resets_at: Date.now() / 1000 + 3600 } } }) });
  await a.close();
  const b = await cabin(t, home);
  assert.equal(b.view().sessions[0].name, '論文');
  assert.equal(b.view().usage.claude.windows[0].left, 69);
});

function runHook(file, args, input, env) {
  return new Promise((ok) => {
    const started = Date.now();
    const p = spawn(process.execPath, [join(import.meta.dirname, '..', 'hooks', file), ...args], { env: { ...process.env, ...env } });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => ok({ code, out, err, ms: Date.now() - started }));
    p.stdin.end(input);
  });
}

test('通知程式只送出約定好的欄位，不送訊息內容', async (t) => {
  const c = await cabin(t);
  const input = JSON.stringify({ hook_event_name: 'PermissionRequest', session_id: 's9', cwd: 'C:\\shop', tool_name: 'Bash', tool_input: { command: 'SECRET-COMMAND' }, prompt: 'SECRET-PROMPT', transcript_path: '' });
  const r = await runHook('notify.mjs', ['claude'], input, { AGENT_CABIN_PORT: String(c.port), CLAUDE_CODE_ENTRYPOINT: 'claude-desktop', CLAUDE_CODE_HOST_SESSION_ID: 'local_11111111-2222-4333-8444-555555555555' });
  assert.deepEqual([r.code, r.out, r.err], [0, '', '']);
  const [s] = c.view().sessions;
  assert.equal(s.status, 'waiting');
  assert.equal(s.link, 'claude://code/continue?session=local_11111111-2222-4333-8444-555555555555');
  await c.close();
  assert.doesNotMatch(readFileSync(join(c.home, '.agent-cabin/data/state.json'), 'utf8'), /SECRET/);
});

test('小屋沒開或收到怪東西時，通知程式安靜又快速地結束', async () => {
  for (const [file, args] of [['notify.mjs', ['codex']], ['statusline.mjs', []]]) {
    for (const input of ['{"hook_event_name":"Stop","session_id":"x","rate_limits":{"five_hour":{"used_percentage":31}}}', 'not json', '']) {
      const r = await runHook(file, args, input, { AGENT_CABIN_PORT: '9' });
      assert.equal(r.code, 0);
      assert.equal(r.err, '');
      assert.ok(r.ms < 2800, `${file} 花了 ${r.ms}ms`);
    }
  }
});

test('狀態列顯示剩餘量並交給小屋', async (t) => {
  const c = await cabin(t);
  const input = JSON.stringify({ rate_limits: { five_hour: { used_percentage: 31, resets_at: Date.now() / 1000 + 3600 }, seven_day: { used_percentage: 11, resets_at: Date.now() / 1000 + 9e5 } } });
  const r = await runHook('statusline.mjs', [], input, { AGENT_CABIN_PORT: String(c.port) });
  assert.equal(r.out.trim(), '5 小時剩 69% · 每週剩 89%');
  assert.deepEqual(c.view().usage.claude.windows.map((w) => w.left), [69, 89]);
});

function fakePet() {
  const pets = [];
  const makePet = (on) => { const p = { ...on, shown: [], calls: [], closed: false, show: (people, on, usage) => { Object.assign(p, { shown: people, usage }); }, call: (who) => { p.calls.push(who?.name ?? 'ring'); }, close: () => { p.closed = true; } }; pets.push(p); return p; };
  return { pets, makePet };
}

test('等你的角色會到桌面；在桌面按過就放下，也可以關掉', async (t) => {
  const { pets, makePet } = fakePet();
  const c = await cabin(t, undefined, { makePet });
  assert.equal(c.view().desk, 'on');
  await call(c.port, { headers: mine, body: event() });
  assert.equal(pets[0].shown[0].pose, 'working', '沒開視窗時，工作中的也在桌面');
  await call(c.port, { headers: mine, body: event({ event: 'PermissionRequest', tool: 'Bash', at: Date.now() + 1 }) });
  assert.equal(pets[0].shown[0].text, '我想執行指令，請你同意或拒絕。');
  pets[0].onSeen('claude:s1');
  assert.equal(pets[0].shown[0].text, null);
  assert.equal(c.view().sessions[0].acked, true);
  await call(c.port, { headers: mine, body: event({ event: 'PermissionRequest', tool: 'Edit', at: Date.now() + 9000 }) });
  assert.equal(pets[0].shown.length, 1);
  await call(c.port, { path: '/desk', headers: mine, body: '{"on":false}' });
  assert.deepEqual([c.view().desk, pets[0].shown, pets[0].closed], ['off', [], false], '寵物收起來，右下角的小圖示還在');
  pets[0].onSwitch(true); // from the tray
  assert.equal(c.view().desk, 'on');
  assert.equal(pets[0].shown.length, 1);
  await c.close();
  assert.equal(pets[0].closed, true);
});

test('桌面角色壞掉時，小屋照常運作，改回用通知', async (t) => {
  const { pets, makePet } = fakePet();
  const c = await cabin(t, undefined, { makePet });
  pets[0].onGone();
  assert.equal(c.view().desk, 'none');
  assert.equal((await call(c.port, { headers: mine, body: event() })).status, 200);
});

test('給桌面角色的文字全部轉成英數字元，送到 Windows 才不會變亂碼', () => {
  const line = toLine({ people: [dress({ id: 'claude:a', pose: 'ask', name: '論文 🐱', text: '我想' })] });
  assert.match(line, /^[\x20-\x7e]+\n$/);
  const [p] = JSON.parse(line).people;
  assert.equal(p.name, '論文 🐱');
  assert.equal(p.hide.includes('arm-up'), false);
  assert.equal(p.hide.includes('p-check'), true);
  for (const pose of ['working', 'idle', 'lost', 'seen', 'done', 'error']) assert.equal(dress({ id: 'claude:a', pose, name: 'x', text: null, label: 'y' }).text, '');
});

function openStream(port, id) {
  return new Promise((ok) => {
    const r = request({ host: '127.0.0.1', port, path: `/stream?w=${id}`, headers: { host: `127.0.0.1:${port}` } }, (res) => { res.resume(); ok(() => new Promise((done) => { res.on('close', done); r.destroy(); })); });
    r.on('error', () => {});
    r.end();
  });
}
const nap = (ms) => new Promise((r) => setTimeout(r, ms));

test('看著小屋視窗時寵物回小屋；縮小或關掉視窗後又出來', async (t) => {
  const { pets, makePet } = fakePet();
  const c = await cabin(t, undefined, { makePet });
  await call(c.port, { headers: mine, body: event() });
  const visible = (w, on) => call(c.port, { path: '/visible', headers: mine, body: JSON.stringify({ w, on }) });
  assert.equal(JSON.parse((await visible('nobody', true)).text).ok, false, '沒開的視窗不算');
  const closeWindow = await openStream(c.port, 'win1');
  await visible('win1', true);
  assert.deepEqual(pets[0].shown, []);
  await visible('win1', false);
  assert.deepEqual(pets[0].shown, [], '剛切走先等一下');
  await nap(2700);
  assert.equal(pets[0].shown.length, 1);
  await visible('win1', true);
  await closeWindow();
  await nap(2700);
  assert.equal(pets[0].shown.length, 1);
});

test('從小圖示可以打開視窗和結束小屋；靜音和位置會記住', async (t) => {
  const { pets, makePet } = fakePet();
  const opened = [];
  let ended = false;
  const c = await cabin(t, undefined, { makePet, open: (u) => opened.push(u), onClose: () => { ended = true; } });
  pets[0].onOpen();
  assert.deepEqual(opened, [`http://127.0.0.1:${c.port}/`]);
  await call(c.port, { headers: mine, body: event() });
  pets[0].onSize(66);
  pets[0].onSize(9999);
  await call(c.port, { path: '/mute', headers: mine, body: '{"on":true}' });
  await pets[0].onQuit();
  assert.equal(ended, true);
  assert.equal(pets[0].closed, true);
  const kept = JSON.parse(readFileSync(join(c.home, '.agent-cabin', 'data', 'state.json'), 'utf8'));
  assert.deepEqual([kept.muted, kept.petSize, kept.desk], [true, 66, true], '看不懂的大小不收');
  const again = await cabin(t, c.home, { makePet });
  assert.equal(pets[1].size, 66);
  await again.close();
});

test('沒開視窗時由桌面這邊叫人：響一聲；寵物收起來就用 Windows 通知；靜音就不叫', async (t) => {
  const { pets, makePet } = fakePet();
  const c = await cabin(t, undefined, { makePet });
  const ask = (session, x) => call(c.port, { headers: mine, body: event({ session, event: 'PermissionRequest', tool: 'Bash', at: Date.now(), ...x }) });
  await ask('a');
  await call(c.port, { headers: mine, body: event({ session: 'other' }) });
  assert.deepEqual(pets[0].calls, ['ring'], '同一件事只叫一次');
  await call(c.port, { path: '/desk', headers: mine, body: '{"on":false}' });
  assert.equal(pets[0].calls.length, 1);
  await ask('b');
  assert.deepEqual([pets[0].calls.length, pets[0].calls[1] === 'ring'], [2, false]);
  await call(c.port, { path: '/mute', headers: mine, body: '{"on":true}' });
  await ask('c');
  await openStream(c.port, 'w');
  await call(c.port, { path: '/mute', headers: mine, body: '{"on":false}' });
  await ask('d');
  assert.equal(pets[0].calls.length, 2, '靜音，或視窗開著會自己響');
});

test('別人的 Windows 用預設設定時，桌面寵物也跑得起來', { skip: process.platform !== 'win32' }, async () => {
  // No input: it starts, sees that the cabin is closed, and stops without showing anything.
  const child = spawn(...PET_COMMAND, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, PSExecutionPolicyPreference: 'Restricted' } });
  let err = '';
  child.stderr.on('data', (d) => { err += d; });
  assert.equal(await new Promise((r) => child.on('close', r)), 0, err);
});

const quotaAt = (left, now = Date.now()) => ({ at: now, windows: [{ label: '5 小時', state: 'ok', used: 100 - left, left, resetsAt: now + 3600e3 }, { label: '每週', state: 'reset', used: null, left: null, resetsAt: now - 1 }] });

test('滑鼠移到寵物上看得到 token 和剩餘量；數字變了不用重畫', () => {
  const p = { id: 'claude:a', source: 'claude', pose: 'working', name: '論文', text: null, label: 'Claude，工作中', link: 'claude://x' };
  const a = dress({ ...p, tokens: 1234567 }, { claude: quotaAt(23), codex: quotaAt(5) });
  assert.equal(a.tip, '論文\nClaude，工作中\n用了 123 萬 token\nClaude 剩餘量：5 小時 23%，每週 已重置\n點一下過去看，按住可以搬');
  assert.equal(dress({ ...p, tokens: 2234567 }, { claude: quotaAt(22) }).key, a.key);
  assert.equal(dress({ ...p, tokens: null }, { claude: null }).tip, '論文\nClaude，工作中\n點一下過去看，按住可以搬');
});

test('在背景時額度快用完，提醒一次；靜音或視窗開著就不從這裡提醒', async (t) => {
  const { pets, makePet } = fakePet();
  const c = await cabin(t, undefined, { makePet });
  const limits = (used, inHours) => call(c.port, { path: '/limits', headers: mine, body: JSON.stringify({ rate_limits: { five_hour: { used_percentage: used, resets_at: Math.round(Date.now() / 1000) + inHours * 3600 } } }) });
  await limits(80, 1);
  assert.equal(pets[0].usage.claude.windows[0].left, 20);
  assert.deepEqual(pets[0].calls, []);
  await limits(95, 2);
  await limits(96, 2);
  assert.deepEqual(pets[0].calls, ['Claude 快用完了'], '同一段額度只提醒一次');
  await call(c.port, { path: '/mute', headers: mine, body: '{"on":true}' });
  await limits(97, 3);
  assert.equal(pets[0].calls.length, 1);
});

test('有新版只說一次；按了才更新，更新好就重新打開', async (t) => {
  const { pets, makePet } = fakePet();
  let found = { version: '0.3.0', news: ['比較快'] }, applied = 0, restarted = 0, finish, fail;
  const updater = { version: '0.2.0', look: async () => found, apply: () => { applied++; return new Promise((ok, no) => { finish = ok; fail = no; }); } };
  const c = await cabin(t, undefined, { makePet, updater, restart: () => { restarted++; } });
  const settle = () => new Promise((r) => setTimeout(r, 50));
  await settle();
  assert.deepEqual(c.view().update, { version: '0.3.0', news: ['比較快'], state: 'new', error: null, skipped: false });
  assert.deepEqual(pets[0].calls, ['小屋有新版']);
  await c.refresh(); await settle();
  assert.deepEqual([applied, pets[0].calls.length], [0, 1], '沒按就不更新，也不再吵');

  const act = async (path, body = {}) => JSON.parse((await call(c.port, { path, headers: mine, body: JSON.stringify(body) })).text).ok;
  assert.equal((await call(c.port, { path: '/update', body: '{}' })).status, 403, '別的網頁不能叫它更新');
  assert.equal(await act('/skip', { version: '9.9.9' }), false);
  assert.equal(await act('/skip', { version: '0.3.0' }), true);
  assert.equal(c.view().update.skipped, true);

  assert.equal(await act('/update'), true);
  assert.equal(await act('/update'), false, '正在更新時不會再來一次');
  assert.equal(c.view().update.state, 'working');
  fail(new Error('下載失敗。')); await settle();
  assert.deepEqual([c.view().update.state, c.view().update.error, restarted], ['failed', '下載失敗。', 0]);

  assert.equal(await act('/update'), true);
  finish(); await settle();
  assert.deepEqual([applied, restarted], [2, 1]);
  assert.equal(JSON.parse(readFileSync(join(c.home, '.agent-cabin', 'data', 'state.json'), 'utf8')).skipped, '0.3.0');
});

test('更新到一半按結束：等更新做完才關，而且不再打開', async (t) => {
  const { pets, makePet } = fakePet();
  let finish, restarted = 0, closed = 0;
  const updater = { version: '0.2.0', look: async () => ({ version: '0.3.0', news: [] }), apply: () => new Promise((ok) => { finish = ok; }) };
  const c = await cabin(t, undefined, { makePet, updater, restart: () => { restarted++; }, onClose: () => { closed++; } });
  const settle = () => new Promise((r) => setTimeout(r, 50));
  await settle();
  await call(c.port, { path: '/update', headers: mine, body: '{}' });
  pets[0].onQuit(); await settle();
  assert.equal(closed, 0);
  finish(); await settle();
  assert.deepEqual([closed, restarted], [1, 0]);
});

test('關掉自動檢查就不再問 GitHub', async (t) => {
  const { pets, makePet } = fakePet();
  let looks = 0;
  const updater = { version: '0.2.0', look: async () => { looks++; return null; }, apply: async () => {} };
  const c = await cabin(t, undefined, { makePet, updater });
  assert.equal(looks, 1);
  pets[0].onLook(false);
  await c.refresh(); await c.refresh();
  assert.equal(looks, 1);
  pets[0].onLook(true);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(looks, 2);
});

test('沒同意就不問剩餘量；同意後才問，登入後自己更新，也可以停止', async (t) => {
  let answer = { state: 'login' };
  const asked = [], opened = [];
  const limits = { at: Date.now(), plan: null, windows: [{ minutes: 300, used: 35, resetsAt: Date.now() + 3600e3 }] };
  const asker = { read: async (who) => { asked.push(who); return answer; }, login: (who) => { opened.push(who); return true; }, install: () => false };
  const c = await cabin(t, undefined, { asker });
  const act = async (path, body) => { const { ok } = JSON.parse((await call(c.port, { path, headers: mine, body: JSON.stringify(body) })).text); await new Promise((r) => setTimeout(r, 30)); return ok; };
  await c.refresh();
  assert.deepEqual([asked, c.view().ask.claude], [[], { on: false, state: 'idle' }]);
  assert.equal((await call(c.port, { path: '/ask', body: '{"who":"claude","on":true}' })).status, 403);

  assert.equal(await act('/ask', { who: 'claude', on: true }), true);
  assert.deepEqual([asked, c.view().ask.claude, c.view().usage.claude], [['claude'], { on: true, state: 'login' }, null]);
  assert.equal(await act('/signin', { who: 'claude' }), true);
  assert.equal(await act('/signin', { who: '__proto__' }), false);
  assert.equal(await act('/install', { who: 'codex' }), false);
  assert.deepEqual(opened, ['claude']);

  answer = { state: 'ok', limits };
  await act('/ask', { who: 'claude', on: true });
  await act('/ask', { who: 'codex', on: true });
  assert.deepEqual([c.view().ask.claude.state, c.view().usage.claude.windows[0].left, c.view().usage.codex.windows[0].left], ['ok', 65, 65]);
  await c.refresh(); await c.refresh();
  assert.equal(asked.length, 3, '十分鐘內不再問');

  await act('/ask', { who: 'claude', on: false });
  assert.equal(c.view().ask.claude.on, false);
  answer = { state: 'old' };
  await act('/ask', { who: 'claude', on: true });
  assert.deepEqual(c.view().ask.claude, { on: false, state: 'old' }, '太舊的版本會花額度，所以自己停下來');
  await c.close();
  assert.deepEqual(JSON.parse(readFileSync(join(c.home, '.agent-cabin', 'data', 'state.json'), 'utf8')).ask, { claude: false, codex: true });
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startCabin } from '../src/server.mjs';
import { dress, toLine } from '../src/pet.mjs';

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
  const makePet = (on) => { const p = { ...on, shown: [], closed: false, show: (people) => { p.shown = people; }, close: () => { p.closed = true; } }; pets.push(p); return p; };
  return { pets, makePet };
}

test('等你的角色會到桌面；在桌面按過就放下，也可以關掉', async (t) => {
  const { pets, makePet } = fakePet();
  const c = await cabin(t, undefined, { makePet });
  assert.equal(c.view().desk, 'on');
  await call(c.port, { headers: mine, body: event() });
  assert.deepEqual(pets[0].shown, []);
  await call(c.port, { headers: mine, body: event({ event: 'PermissionRequest', tool: 'Bash', at: Date.now() + 1 }) });
  assert.equal(pets[0].shown[0].text, '我想執行指令，請你同意或拒絕。');
  pets[0].onSeen('claude:s1');
  assert.deepEqual(pets[0].shown, []);
  assert.equal(c.view().sessions[0].acked, true);
  await call(c.port, { path: '/desk', headers: mine, body: '{"on":false}' });
  assert.equal(pets[0].closed, true);
  assert.equal(c.view().desk, 'off');
  await call(c.port, { path: '/desk', headers: mine, body: '{"on":true}' });
  assert.equal(pets.length, 2);
  await c.close();
  assert.equal(pets[1].closed, true);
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
});

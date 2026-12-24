import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { createAsker, findClaude, findCodex, parseClaudeUsage, terminalScript } from '../src/ask.mjs';

const NOW = new Date(2026, 11, 25, 3, 38).getTime();
const at = (...d) => new Date(...d).getTime();
function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cabin-問-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('讀得懂 Claude Code 報的剩餘量', () => {
  const text = 'You are currently using your subscription\n\nCurrent session: 35% used · 2h 48m of 5h · resets Dec 25, 5:50am (Asia/Taipei)\nCurrent week (all models): 5% used · day 1 of 7 · resets Dec 31, 3pm (Asia/Taipei)\n\nLast 24h · 924 requests\n  92%  Start fresh';
  assert.deepEqual(parseClaudeUsage(text, NOW), { at: NOW, plan: null, windows: [{ minutes: 300, used: 35, resetsAt: at(2026, 11, 25, 5, 50) }, { minutes: 10080, used: 5, resetsAt: at(2026, 11, 31, 15) }] });
  const when = (s) => parseClaudeUsage(`Current session: 35% used · resets ${s}`, NOW)?.windows[0].resetsAt;
  assert.deepEqual([when('5:50am'), when('2am (Asia/Taipei)'), when('Jan 1, 12am (Asia/Taipei)'), when('Dec 25 at 12pm')], [at(2026, 11, 25, 5, 50), at(2026, 11, 26, 2), at(2027, 0, 1, 0), at(2026, 11, 25, 12)]);
});

test('剛重置、還沒用過也讀得懂；看不懂就不亂猜', () => {
  assert.deepEqual(parseClaudeUsage('Current session: 0% used', NOW).windows, [{ minutes: 300, used: 0, resetsAt: NOW }]);
  for (const bad of [undefined, null, '', 'Not logged in', 'Current session: 35% used', 'Current session: 35% used · resets soon', 'Current session: lots used · resets 5am']) assert.equal(parseClaudeUsage(bad, NOW), null, String(bad));
});

// Stand-ins for the official programs. They write down how they were called.
function fake(t, usage, loggedIn = true) {
  const dir = temp(t), file = join(dir, 'claude.mjs'), log = join(dir, 'log.txt');
  writeFileSync(file, `import { appendFileSync } from 'node:fs';
    const args = process.argv.slice(2);
    appendFileSync(${JSON.stringify(log)}, JSON.stringify([args, process.env.ANTHROPIC_API_KEY ?? null]) + '\\n');
    console.log(JSON.stringify(args[0] === 'auth' ? { loggedIn: ${loggedIn}, email: 'x' } : ${JSON.stringify(usage)}));`);
  return { find: { claude: () => [process.execPath, file] }, calls: () => readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) };
}
test('問 Claude：不用 API 金鑰、限制花費、不觸發通知；沒登入、太舊、看不懂都分得出來', async (t) => {
  const good = fake(t, { num_turns: 0, is_error: false, result: 'Current session: 35% used · resets Dec 25, 5:50am (Asia/Taipei)' });
  const before = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'fake-for-test';
  t.after(() => { if (before === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = before; });
  const r = await createAsker({ find: good.find, now: () => NOW }).read('claude');
  assert.deepEqual([r.state, r.limits.windows[0].used], ['ok', 35]);
  const [[args, key]] = good.calls();
  assert.equal(key, null);
  for (const need of ['/usage', '--no-session-persistence', '{"disableAllHooks":true}', '--max-budget-usd']) assert.ok(args.includes(need), need);

  const state = async (usage, loggedIn) => (await createAsker({ find: fake(t, usage, loggedIn).find }).read('claude')).state;
  assert.equal(await state({ num_turns: 1, is_error: false, result: '你想問什麼？' }), 'old');
  assert.equal(await state({ num_turns: 0, is_error: true, result: 'Not logged in' }, false), 'login');
  assert.equal(await state({ num_turns: 0, is_error: false, result: 'Something new' }), 'unreadable');
  assert.equal((await createAsker({ find: { claude: () => null } }).read('claude')).state, 'missing');
  assert.equal((await createAsker({ find: { claude: () => [join(tmpdir(), 'not-here.exe')] } }).read('claude')).state, 'failed');
});

test('問 Codex：拿得到數字；沒登入分得出來；程式中途結束也不會卡住', async (t) => {
  const dir = temp(t);
  const codex = (name, answer) => {
    const file = join(dir, `${name}.mjs`);
    writeFileSync(file, `import { createInterface } from 'node:readline';
      createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l);
        if (m.id === 1) console.log(JSON.stringify({ id: 1, result: {} }));
        if (m.method === 'account/rateLimits/read') { ${answer} } });`);
    return createAsker({ find: { codex: () => [process.execPath, file] }, now: () => NOW }).read('codex');
  };
  const tell = (x) => `console.log(JSON.stringify({ id: 2, ...${JSON.stringify(x)} }));`;
  assert.deepEqual(await codex('ok', tell({ result: { rateLimits: { planType: 'plus', primary: { usedPercent: 38, windowDurationMins: 300, resetsAt: 1798144689 }, secondary: null } } })),
    { state: 'ok', limits: { at: NOW, plan: 'plus', windows: [{ minutes: 300, used: 38, resetsAt: 1798144689000 }] } });
  assert.equal((await codex('login', tell({ error: { message: 'codex account authentication required to read rate limits' } }))).state, 'login');
  assert.equal((await codex('new', tell({ result: {} }))).state, 'unreadable');
  assert.equal((await codex('gone', 'process.exit(1)')).state, 'failed');
});

test('找得到官方程式；有好幾版 Codex 就用最新的', (t) => {
  const dir = temp(t), touch = (...p) => { mkdirSync(join(dir, ...p, '..'), { recursive: true }); writeFileSync(join(dir, ...p), ''); return join(dir, ...p); };
  assert.equal(findClaude({ PATH: '' }, dir), null);
  const native = touch('.local', 'bin', 'claude.exe');
  assert.deepEqual(findClaude({ PATH: `relative${delimiter}${join(dir, 'nothing')}` }, dir), [native]);
  const npm = touch('npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
  assert.deepEqual(findClaude({ PATH: join(dir, 'npm') }, dir), [npm]);

  assert.equal(findCodex({ PATH: '', LOCALAPPDATA: dir }), null);
  const old = touch('OpenAI', 'Codex', 'bin', 'aaa', 'codex.exe'), fresh = touch('OpenAI', 'Codex', 'bin', 'bbb', 'codex.exe');
  utimesSync(old, 1, 1);
  assert.deepEqual(findCodex({ PATH: '', LOCALAPPDATA: dir }), [fresh]);
});

test('登入視窗只執行官方程式；路徑裡的引號不會變成指令', () => {
  const opened = [];
  const a = createAsker({ find: { claude: () => ["C:\\it's\\claude.exe"], codex: () => null }, open: (s) => opened.push(s) });
  assert.deepEqual([a.login('claude'), a.login('codex'), a.install('codex')], [true, false, false]);
  assert.match(opened[0], /& 'C:\\it''s\\claude\.exe' 'auth' 'login'/);
  assert.match(terminalScript('x', []), /Read-Host/);
});

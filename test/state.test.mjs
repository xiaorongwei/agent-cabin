import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createState } from '../src/state.mjs';

const T0 = 1_800_000_000_000;
const MIN = 60_000;
const HOUR = 60 * MIN;

function ev(event, at = 0, extra = {}) {
  return { source: 'claude', session: 's1', cwd: 'C:\\work\\thesis', event, at: T0 + at, ...extra };
}
function run(events, opts) {
  const s = createState(opts);
  for (const e of events) s.apply(e);
  return s;
}
const only = (s, at = 0) => {
  const list = s.snapshot(T0 + at).sessions;
  assert.equal(list.length, 1);
  return list[0];
};

test('開對話但還沒送訊息時不出現，送出後才出現並開始工作', () => {
  const s = createState();
  s.apply(ev('SessionStart'));
  assert.equal(s.snapshot(T0).sessions.length, 0);
  s.apply(ev('UserPromptSubmit', 1000));
  const c = only(s, 1000);
  assert.equal(c.status, 'working');
  assert.equal(c.name, 'thesis');
});

test('要審核時舉手，同一個工具做完就放下', () => {
  const s = run([ev('UserPromptSubmit'), ev('PreToolUse', 1000, { tool: 'Bash' }), ev('PermissionRequest', 1100, { tool: 'Bash' })]);
  const c = only(s, 121_100);
  assert.equal(c.status, 'waiting');
  assert.equal(c.waitingSince, T0 + 1100);
  s.apply(ev('PostToolUse', 130_000, { tool: 'Bash' }));
  assert.equal(only(s, 130_000).status, 'working');
});

test('平行執行的其他工具做完，不會讓舉著的手放下', () => {
  const s = run([ev('UserPromptSubmit'), ev('PermissionRequest', 1000, { tool: 'Bash' }), ev('PostToolUse', 1500, { tool: 'Read' }), ev('PreToolUse', 1600, { tool: 'Grep' })]);
  assert.equal(only(s, 2000).status, 'waiting');
});

test('拒絕之後它繼續做下一步，手會放下', () => {
  const s = run([ev('UserPromptSubmit'), ev('PermissionRequest', 1000, { tool: 'Bash' }), ev('PreToolUse', 9000, { tool: 'Read' })]);
  assert.equal(only(s, 9000).status, 'working');
});

test('問問題和提計畫也算等你', () => {
  for (const tool of ['AskUserQuestion', 'ExitPlanMode']) {
    const s = run([ev('UserPromptSubmit'), ev('PreToolUse', 1000, { tool })]);
    assert.equal(only(s, 1000).status, 'waiting', tool);
  }
});

test('通知幾乎同時送到、順序顛倒時，仍然會舉手', () => {
  const s = run([ev('UserPromptSubmit'), ev('PreToolUse', 1100, { tool: 'Bash' }), ev('PermissionRequest', 1050, { tool: 'Bash' })]);
  assert.equal(only(s, 1200).status, 'waiting');
});

test('舊的通知晚到，不會蓋掉新的狀態', () => {
  const s = run([ev('UserPromptSubmit'), ev('Stop', 10_000), ev('PostToolUse', 4000, { tool: 'Bash' })]);
  assert.equal(only(s, 10_000).status, 'done');
});

test('做完了，點過之後變成閒著', () => {
  const s = run([ev('UserPromptSubmit'), ev('Stop', 5000)]);
  const c = only(s, 5000);
  assert.equal(c.status, 'done');
  assert.equal(s.markSeen(c.id), true);
  assert.equal(only(s, 6000).status, 'idle');
});

test('點舉手的角色只記住你看過了，不會假裝它在工作', () => {
  const s = run([ev('UserPromptSubmit'), ev('PermissionRequest', 1000, { tool: 'Bash' })]);
  s.markSeen(only(s, 1000).id);
  const c = only(s, 2000);
  assert.equal(c.status, 'waiting');
  assert.equal(c.acked, true);
  s.apply(ev('PermissionRequest', 60_000, { tool: 'Bash' }));
  assert.equal(only(s, 60_000).acked, false);
});

test('出錯和被你中斷', () => {
  assert.equal(only(run([ev('UserPromptSubmit'), ev('StopFailure', 1000)]), 1000).status, 'error');
  assert.equal(only(run([ev('UserPromptSubmit'), ev('Interrupt', 1000)]), 1000).status, 'idle');
});

test('說在工作但超過 10 分鐘沒動靜，顯示沒消息；有動靜就恢復', () => {
  const s = run([ev('UserPromptSubmit')]);
  assert.equal(only(s, 10 * MIN).status, 'working');
  assert.equal(only(s, 10 * MIN + 1).status, 'lost');
  s.apply(ev('PostToolUse', 11 * MIN, { tool: 'Bash' }));
  assert.equal(only(s, 11 * MIN).status, 'working');
});

test('24 小時沒動靜就回家，再送訊息會帶著原本的名字回來', () => {
  const s = run([ev('UserPromptSubmit'), ev('Stop', 1000)]);
  s.rename(only(s, 1000).id, '論文');
  assert.equal(s.snapshot(T0 + 25 * HOUR).sessions.length, 0);
  s.apply(ev('UserPromptSubmit', 26 * HOUR));
  assert.equal(only(s, 26 * HOUR).name, '論文');
});

test('讓它回家後會消失，有動靜再帶著名字回來', () => {
  const s = run([ev('UserPromptSubmit')]);
  s.rename('claude:s1', '論文');
  assert.equal(s.sendHome('claude:s1'), true);
  assert.equal(s.snapshot(T0).sessions.length, 0);
  s.apply(ev('UserPromptSubmit', 1000));
  assert.equal(only(s, 1000).name, '論文');
});

test('對話結束就離開', () => {
  const s = run([ev('UserPromptSubmit'), ev('SessionEnd', 1000)]);
  assert.equal(s.snapshot(T0 + 1000).sessions.length, 0);
});

test('子代理不會讓做完的角色又變成工作中，但它要審核時會舉手', () => {
  const s = run([ev('UserPromptSubmit'), ev('Stop', 1000), ev('PreToolUse', 2000, { tool: 'Read', agent: 'a1' })]);
  assert.equal(only(s, 2000).status, 'done');
  s.apply(ev('PermissionRequest', 3000, { tool: 'Bash', agent: 'a1' }));
  assert.equal(only(s, 3000).status, 'waiting');
  s.apply(ev('PostToolUse', 9000, { tool: 'Bash', agent: 'a1' }));
  assert.equal(only(s, 9000).status, 'done');
});

test('同一個資料夾的多個對話會編號，改名後不編號', () => {
  const s = run([ev('UserPromptSubmit'), ev('UserPromptSubmit', 10, { session: 's2' }), ev('UserPromptSubmit', 20, { session: 's3', cwd: 'C:\\other' })]);
  const names = () => s.snapshot(T0 + 30).sessions.map((c) => c.name).sort();
  assert.deepEqual(names(), ['other', 'thesis 1', 'thesis 2']);
  s.rename('claude:s2', '  論文  ');
  assert.deepEqual(names(), ['other', 'thesis 1', '論文']);
  s.rename('claude:s2', '');
  assert.deepEqual(names(), ['other', 'thesis 1', 'thesis 2']);
});

test('忙的人位置固定，不會因為有動靜就換位子', () => {
  const s = run([ev('UserPromptSubmit', 0, { session: 'a', cwd: '/a' }), ev('UserPromptSubmit', 10, { session: 'b', cwd: '/b' }), ev('PostToolUse', 500, { session: 'b', cwd: '/b' })]);
  assert.deepEqual(s.snapshot(T0 + 600).sessions.map((c) => c.session), ['a', 'b']);
});

test('等你的排最前面，等最久的更前面，再來是做完的', () => {
  const s = run([
    ev('UserPromptSubmit', 0, { session: 'a', cwd: '/a' }),
    ev('UserPromptSubmit', 0, { session: 'b', cwd: '/b' }), ev('PermissionRequest', 5000, { session: 'b', cwd: '/b', tool: 'Bash' }),
    ev('UserPromptSubmit', 0, { session: 'c', cwd: '/c' }), ev('PermissionRequest', 2000, { session: 'c', cwd: '/c', tool: 'Bash' }),
    ev('UserPromptSubmit', 0, { session: 'd', cwd: '/d' }), ev('Stop', 3000, { session: 'd', cwd: '/d' }),
  ]);
  assert.deepEqual(s.snapshot(T0 + 6000).sessions.map((c) => c.session), ['c', 'b', 'd', 'a']);
});

test('跳轉連結只接受格式正確的編號', () => {
  const uuid = '01900000-0000-7000-8000-000000000001';
  const link = (extra) => only(run([ev('UserPromptSubmit', 0, extra)])).link;
  assert.equal(link({ source: 'codex', session: uuid, transcript: 'C:/x/r.jsonl' }), `codex://threads/${uuid}`);
  assert.equal(link({ entry: 'claude-desktop', host: `local_${uuid}` }), `claude://code/continue?session=local_${uuid}`);
  assert.equal(link({ entry: 'claude-desktop', host: 'x"><script>' }), 'claude://code/main-window');
  assert.equal(link({ entry: 'claude-vscode', cwd: 'C:\\我的 專案' }), `vscode://file/C:/${encodeURIComponent('我的 專案')}`);
  assert.equal(link({ entry: 'cli' }), null);
  assert.equal(link({ source: 'codex', session: 'not a uuid', transcript: 'C:/x/r.jsonl' }), null);
});

test('壞掉的通知直接忽略', () => {
  const s = createState();
  for (const bad of [null, 'x', {}, ev('UserPromptSubmit', 0, { source: 'other' }), ev('UserPromptSubmit', 0, { session: '' }), ev('Whatever'), ev('UserPromptSubmit', 0, { at: 'soon' })]) {
    assert.equal(s.apply(bad), false);
  }
  assert.equal(s.snapshot(T0).sessions.length, 0);
});

test('重開小屋時，名字留著，原本在忙的先顯示沒消息', () => {
  const s = run([ev('UserPromptSubmit'), ev('UserPromptSubmit', 0, { session: 's2', cwd: '/b' }), ev('Stop', 10, { session: 's2', cwd: '/b' })]);
  s.rename('claude:s1', '論文');
  const again = createState({ saved: JSON.parse(JSON.stringify(s.save())) });
  const by = Object.fromEntries(again.snapshot(T0 + 100).sessions.map((c) => [c.session, c]));
  assert.equal(by.s1.status, 'lost');
  assert.equal(by.s1.name, '論文');
  assert.equal(by.s2.status, 'done');
});

test('存檔壞掉時從空的小屋開始', () => {
  for (const saved of [null, 5, { sessions: 'x' }, { sessions: [null, { id: 3 }] }]) {
    assert.equal(createState({ saved }).snapshot(T0).sessions.length, 0);
  }
});

test('Codex 交給 AI 自動審核時，照樣工作不舉手', () => {
  const auto = (at, x) => ev('PermissionRequest', at, { source: 'codex', tool: 'Bash', auto: true, ...x });
  const s = run([ev('UserPromptSubmit', 0, { source: 'codex', transcript: 'C:/x/r.jsonl' }), auto(1000)]);
  assert.deepEqual([only(s, 1000).status, only(s, 1000).waitingSince], ['working', null]);
  // Somebody really waiting for you is not hidden by an automatic one.
  const both = run([ev('UserPromptSubmit', 0, { source: 'codex', transcript: 'C:/x/r.jsonl' }), ev('PermissionRequest', 1000, { source: 'codex', tool: 'apply_patch' }), auto(1500)]);
  assert.equal(only(both, 1500).status, 'waiting');
});

test('等你時，會記得是哪個工具在等', () => {
  const s = run([ev('UserPromptSubmit', 0), ev('PreToolUse', 1000, { tool: 'Read' }), ev('PermissionRequest', 2000, { tool: 'Bash', agent: 'helper' })]);
  assert.equal(only(s, 2000).waitingTool, 'Bash');
  assert.equal(only(run([ev('UserPromptSubmit')])).waitingTool, null);
});

test('Codex 自己在背景開的臨時對話沒有紀錄檔，不算一個人', () => {
  const codex = (event, at, x) => ev(event, at, { source: 'codex', ...x });
  const s = run([codex('UserPromptSubmit', 0), codex('Stop', 1000)]);
  assert.equal(s.snapshot(T0 + 1000).sessions.length, 0);
  s.apply(codex('UserPromptSubmit', 2000, { transcript: 'C:/x/rollout.jsonl' }));
  s.apply(codex('Stop', 3000));
  assert.equal(only(s, 3000).status, 'done');
});

const none = { approval: 0, question: 0 };
test('每天數你被問幾次，審核和問題分開，同一件事只算一次', () => {
  const s = run([
    ev('UserPromptSubmit', 0),
    ev('PermissionRequest', 1000, { tool: 'Bash' }),
    ev('Notification', 7000, { kind: 'permission_prompt' }), // the same request again
    ev('PostToolUse', 9000, { tool: 'Bash' }),
    ev('PreToolUse', 20_000, { tool: 'AskUserQuestion' }),
    ev('PermissionRequest', 20_100, { tool: 'AskUserQuestion' }), // the same question again
    ev('PermissionRequest', 60_000, { tool: 'Bash', source: 'codex', transcript: 'C:/x/r.jsonl' }),
    ev('PermissionRequest', 70_000, { tool: 'Bash', source: 'codex', transcript: 'C:/x/r.jsonl' }), // it asked again after a no
    ev('PermissionRequest', 80_000, { tool: 'Bash', source: 'codex', transcript: 'C:/x/r.jsonl', auto: true }), // not you
  ]);
  const [day, ...rest] = s.asked();
  assert.equal(rest.length, 0);
  assert.match(day.day, /^\d{4}-\d\d-\d\d$/);
  assert.deepEqual([day.claude, day.codex], [{ approval: 1, question: 1 }, { approval: 2, question: 0 }]);
});

test('沒被問的日子也留下紀錄，重開小屋後次數還在，壞掉的紀錄不會當機', () => {
  const s = run([ev('UserPromptSubmit', 0), ev('PermissionRequest', 1000, { tool: 'Bash' }), ev('UserPromptSubmit', 26 * HOUR)]);
  assert.deepEqual(s.asked().map((d) => d.claude), [{ approval: 1, question: 0 }, none]);
  const again = createState({ saved: JSON.parse(JSON.stringify(s.save())) });
  assert.deepEqual(again.asked(), s.asked());
  assert.deepEqual(createState({ saved: { asked: [null, 3, { day: 5 }, { day: '2026-12-25', claude: { approval: 'x' } }] } }).asked(), [{ day: '2026-12-25', claude: none, codex: none }]);
});

test('桌面版更新、關閉或關機時，角色留著喝茶；終端機的對話關掉就回家', () => {
  const app = (event, at = 0, more) => ev(event, at, { entry: 'claude-desktop', host: 'local_1', ...more });
  const after = (...events) => run(events).snapshot(T0 + 10_000).sessions.map((s) => s.status);
  assert.deepEqual(after(app('UserPromptSubmit'), app('SessionEnd', 1000)), ['idle'], '做到一半被關掉');
  assert.deepEqual(after(app('UserPromptSubmit'), app('PermissionRequest', 500, { tool: 'Bash' }), app('SessionEnd', 1000)), ['idle'], '問題已經不在了，不再舉手');
  assert.deepEqual(after(app('UserPromptSubmit'), app('Stop', 500), app('SessionEnd', 1000)), ['done'], '你還沒看，繼續打勾');
  assert.deepEqual(after(app('UserPromptSubmit', 5000), app('SessionEnd', 1000)), ['working'], '晚到的舊通知不算');
  assert.deepEqual(after(app('SessionEnd')), [], '沒出現過的不會冒出來');
  const codex = { source: 'codex', transcript: 'x.jsonl' };
  assert.deepEqual(after(ev('UserPromptSubmit', 0, codex), ev('SessionEnd', 1000, codex)), ['idle'], 'Codex 也一樣');
  assert.deepEqual(after(ev('UserPromptSubmit', 0, { entry: 'cli' }), ev('SessionEnd', 1000, { entry: 'cli' })), []);

  const s = run([app('UserPromptSubmit'), app('SessionEnd', 23 * 3600e3)]);
  assert.equal(s.snapshot(T0 + 25 * 3600e3).sessions.length, 0, '一直更新也不會讓它永遠不回家');
});

test('同一個桌面對話清空重來，不會變成兩隻', () => {
  const app = (session, at, host = 'local_1') => ev('UserPromptSubmit', at, { session, host, entry: 'claude-desktop' });
  assert.deepEqual(run([app('s1', 0), app('s2', 1000)]).snapshot(T0 + 2000).sessions.map((s) => s.session), ['s2']);
  assert.equal(run([app('s1', 0), app('s2', 1000, 'local_2')]).snapshot(T0 + 2000).sessions.length, 2);
  assert.equal(run([app('s1', 0, ''), app('s2', 1000, '')]).snapshot(T0 + 2000).sessions.length, 2);
});

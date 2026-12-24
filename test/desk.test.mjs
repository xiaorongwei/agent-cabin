import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDesk, DONE_STAYS, SETTLE } from '../src/desk.mjs';

const T0 = 1_800_000_000_000;
const person = (status, x = {}) => ({ id: 'claude:a', source: 'claude', name: '論文', status, waitingFor: null, waitingTool: null, waitingSince: null, acked: false, link: 'claude://code/main-window', ...x });
const asking = (waitingTool, x = {}) => person('waiting', { waitingFor: 'approval', waitingTool, waitingSince: T0, ...x });
const say = (s) => createDesk().view([s], T0)[0]?.text;

test('做完後走到桌面說做完了，過一會兒自己離開', () => {
  const d = createDesk();
  assert.deepEqual(d.view([person('working')], T0), []);
  assert.deepEqual(d.view([person('done')], T0 + 1000), [], '先等一下，確定真的停下來');
  const [p] = d.view([person('done')], T0 + 1000 + SETTLE);
  assert.equal(p.pose, 'done');
  assert.equal(p.name, '論文');
  assert.equal(p.text, '我做完了！');
  assert.equal(p.link, 'claude://code/main-window');
  assert.deepEqual(d.view([person('done')], T0 + 1000 + SETTLE + DONE_STAYS), []);
});

test('剛停下來又繼續工作就不說做完；下次真的做完會再說一次', () => {
  const d = createDesk();
  d.view([person('working')], T0);
  d.view([person('done')], T0 + 100);
  assert.deepEqual(d.view([person('working')], T0 + SETTLE + 200), []);
  d.view([person('done')], T0 + 60_000);
  assert.equal(d.view([person('done')], T0 + 60_000 + SETTLE).length, 1);
});

test('小屋剛打開時，之前就做完的不會跑出來；之後才出現又馬上做完的會', () => {
  const d = createDesk();
  d.view([person('done')], T0);
  assert.deepEqual(d.view([person('done')], T0 + SETTLE), []);
  d.view([person('done'), person('done', { id: 'claude:b' })], T0 + 9000);
  assert.deepEqual(d.view([person('done'), person('done', { id: 'claude:b' })], T0 + 9000 + SETTLE).map((p) => p.id), ['claude:b']);
});

test('需要你時馬上出來，說清楚要你做什麼，一直等到你處理', () => {
  assert.equal(say(asking('Bash')), '我想執行指令，請你同意或拒絕。');
  assert.equal(say(asking('apply_patch')), '我想修改檔案，請你同意或拒絕。');
  assert.equal(say(asking('WebFetch')), '我想上網查資料，請你同意或拒絕。');
  assert.equal(say(asking('mcp__drive__copy_file')), '我想使用外部工具，請你同意或拒絕。');
  assert.equal(say(asking('SomethingNew')), '我想做下一步，請你同意或拒絕。');
  assert.equal(say(asking('')), '我需要你處理一件事，請你過來看看。');
  assert.equal(say(asking('AskUserQuestion', { waitingFor: 'question' })), '我有問題想問你，請你選一個答案。');
  assert.equal(say(asking('ExitPlanMode', { waitingFor: 'question' })), '計畫寫好了，請你看過再決定。');
  const d = createDesk();
  assert.equal(d.view([asking('Bash')], T0)[0].pose, 'ask');
  assert.equal(d.view([asking('Bash')], T0 + 3_600_000).length, 1);
  assert.deepEqual(d.view([asking('Bash', { acked: true })], T0 + 3_600_001), [], '你按過知道了');
});

test('出錯也會跑出來說，而且等你來看', () => {
  const d = createDesk();
  d.view([person('working')], T0);
  d.view([person('error')], T0 + 1);
  const [p] = d.view([person('error')], T0 + 3_600_000);
  assert.equal(p.pose, 'error');
  assert.equal(p.text, '我出錯停下來了，請你來看看。');
  assert.deepEqual(d.view([person('idle')], T0 + 3_600_001), []);
});

test('最多四個，等你的優先', () => {
  const d = createDesk();
  const ids = ['a', 'b', 'c', 'd', 'e'];
  d.view(ids.map((id) => person('working', { id })), T0);
  const now = ids.map((id) => (id === 'e' ? asking('Bash', { id }) : person('done', { id })));
  d.view(now, T0 + 1);
  const out = d.view(now, T0 + 1 + SETTLE);
  assert.equal(out.length, 4);
  assert.equal(out[0].id, 'e');
});

test('在忙、閒著、沒消息的都留在小屋裡', () => {
  const d = createDesk();
  for (const s of ['working', 'idle', 'lost']) assert.deepEqual(d.view([person(s)], T0 + SETTLE * 9), []);
});

const outside = { indoors: false };
test('在背景時全部的人都在桌面：忙的打電腦、沒事的喝茶，都不說話', () => {
  const d = createDesk();
  const all = [person('working', { id: 'a' }), person('idle', { id: 'b' }), person('lost', { id: 'c' }), person('done', { id: 'd' })];
  const out = d.view(all, T0, outside);
  assert.deepEqual(Object.fromEntries(out.map((p) => [p.id, p.pose])), { a: 'working', b: 'idle', c: 'lost', d: 'done' });
  assert.equal(out.every((p) => p.text === null), true);
  assert.equal(out.find((p) => p.id === 'a').label, 'Claude，工作中');
  assert.deepEqual(d.view(all, T0 + 1, { indoors: true }), [], '打開視窗就回小屋');
});

test('在背景做完時先說一聲，之後安靜留在桌面', () => {
  const d = createDesk();
  d.view([person('working')], T0, outside);
  d.view([person('done')], T0 + 1000, outside);
  assert.equal(d.view([person('done')], T0 + 1000 + SETTLE, outside)[0].text, '我做完了！');
  const [p] = d.view([person('done')], T0 + 1000 + SETTLE + DONE_STAYS, outside);
  assert.deepEqual([p.pose, p.text], ['done', null]);
});

test('按過知道了的，在背景時放下手但還留在桌面', () => {
  const [p] = createDesk().view([asking('Bash', { acked: true })], T0, outside);
  assert.deepEqual([p.pose, p.text, p.label], ['seen', null, 'Claude，還在等你']);
});

test('桌面最多六個，需要你的和在忙的優先', () => {
  const list = [...'abcdef'].map((id) => person('idle', { id })).concat(person('working', { id: 'w' }), asking('Bash', { id: 'q' }));
  const out = createDesk().view(list, T0, outside);
  assert.equal(out.length, 6);
  assert.deepEqual(out.slice(0, 2).map((p) => p.id), ['q', 'w']);
});

test('等你時叫一聲，五分鐘還沒處理再叫一聲', () => {
  const d = createDesk();
  assert.equal(d.view([asking('Bash')], T0)[0].calls, 1);
  assert.equal(d.view([asking('Bash')], T0 + 5 * 60_000)[0].calls, 2);
  assert.equal(d.view([person('working')], T0 + 5 * 60_001, outside)[0].calls, 0);
});

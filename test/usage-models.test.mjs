import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createUsage, normalizeClaudeLimits, viewLimits } from '../src/usage.mjs';
import { createModels } from '../src/models.mjs';

const NOW = 1_800_000_000_000;
const S = 1000;
const HOUR = 3600 * S;

function home(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cabin-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, '.codex/sessions/2026/12/23'), { recursive: true });
  mkdirSync(join(dir, '.claude/projects/p'), { recursive: true });
  return dir;
}
const codexLine = (at, used5, usedWeek, total) => JSON.stringify({
  timestamp: new Date(at).toISOString(), type: 'event_msg',
  payload: { type: 'token_count', info: { total_token_usage: { total_tokens: total } }, rate_limits: { plan_type: 'plus', primary: { used_percent: used5, window_minutes: 300, resets_at: (NOW + HOUR) / S }, secondary: { used_percent: usedWeek, window_minutes: 10080, resets_at: (NOW + 48 * HOUR) / S } } },
}) + '\n';
const claudeLine = (id, input, output, extra = {}) => JSON.stringify({ type: 'assistant', message: { id, usage: { input_tokens: input, cache_read_input_tokens: 10, cache_creation_input_tokens: 5, output_tokens: output } }, ...extra }) + '\n';

test('Codex：從最新的紀錄取出剩餘量，跳過壞掉的行', async (t) => {
  const h = home(t);
  const dir = join(h, '.codex/sessions/2026/12/23');
  writeFileSync(join(dir, 'rollout-old.jsonl'), codexLine(NOW - 5 * HOUR, 90, 90, 1));
  writeFileSync(join(dir, 'rollout-new.jsonl'), 'garbage "rate_limits"\n' + codexLine(NOW - 2 * HOUR, 4, 13, 500) + '{"half":');
  const l = await createUsage({ home: h }).codexLimits();
  assert.equal(l.at, NOW - 2 * HOUR);
  const v = viewLimits(l, NOW);
  assert.deepEqual(v.windows.map((w) => [w.label, w.state, w.left, w.used]), [['5 小時', 'ok', 96, 4], ['每週', 'ok', 87, 13]]);
  assert.equal(v.plan, 'plus');
});

test('最後修改時間騙人時，仍以紀錄裡的時間為準', async (t) => {
  const h = home(t);
  const dir = join(h, '.codex/sessions/2026/12/23');
  writeFileSync(join(dir, 'rollout-a.jsonl'), codexLine(NOW - HOUR, 20, 30, 1));
  writeFileSync(join(dir, 'rollout-b.jsonl'), codexLine(NOW - 9 * HOUR, 50, 60, 1));
  utimesSync(join(dir, 'rollout-a.jsonl'), new Date(NOW - 20 * HOUR), new Date(NOW - 20 * HOUR));
  assert.equal((await createUsage({ home: h }).codexLimits()).at, NOW - HOUR);
});

test('過了重置時間就顯示已重置，不沿用舊數字', () => {
  const v = viewLimits({ at: NOW - 9 * HOUR, windows: [{ minutes: 300, used: 80, resetsAt: NOW - HOUR }] }, NOW);
  assert.equal(v.windows[0].state, 'reset');
  assert.equal(v.windows[0].left, null);
});

test('沒有資料就是不知道', async (t) => {
  assert.equal(viewLimits(null, NOW), null);
  assert.equal(await createUsage({ home: join(home(t), 'nope') }).codexLimits(), null);
});

test('Claude 終端機送來的額度：檢查格式、限制在 0 到 100', () => {
  const l = normalizeClaudeLimits({ five_hour: { used_percentage: 31.4, resets_at: (NOW + HOUR) / S }, seven_day: { used_percentage: 140, resets_at: (NOW + HOUR) / S } }, NOW);
  assert.deepEqual(viewLimits(l, NOW).windows.map((w) => [w.label, w.left]), [['5 小時', 69], ['每週', 0]]);
  for (const bad of [null, {}, { five_hour: 'x' }, { five_hour: { used_percentage: '31' } }]) assert.equal(normalizeClaudeLimits(bad, NOW), null);
});

test('Claude token：同一則回覆重複記錄只算一次，新增的內容會接著算', async (t) => {
  const h = home(t);
  const f = join(h, '.claude/projects/p/s1.jsonl');
  writeFileSync(f, claudeLine('m1', 100, 1) + claudeLine('m1', 100, 20) + claudeLine('m2', 200, 30) + '{"type":"user","message":{"content":"\\"usage\\""}}\n');
  const u = createUsage({ home: h });
  const s = { id: 'claude:s1', source: 'claude', session: 's1', transcript: f };
  assert.equal(await u.sessionTokens(s), (100 + 5 + 20) + (200 + 5 + 30), '重複讀取的 10 不算');
  const line = claudeLine('m3', 1, 1);
  appendFileSync(f, line.slice(0, 20));
  assert.equal(await u.sessionTokens(s), 360);
  appendFileSync(f, line.slice(20));
  assert.equal(await u.sessionTokens(s), 360 + 7);
});

test('Claude token：把子代理用掉的也算進去', async (t) => {
  const h = home(t);
  const f = join(h, '.claude/projects/p/s1.jsonl');
  mkdirSync(join(h, '.claude/projects/p/s1/subagents'), { recursive: true });
  writeFileSync(f, claudeLine('m1', 100, 1));
  writeFileSync(join(h, '.claude/projects/p/s1/subagents/agent-x.jsonl'), claudeLine('m9', 10, 1));
  assert.equal(await createUsage({ home: h }).sessionTokens({ id: 'claude:s1', source: 'claude', session: 's1', transcript: f }), 106 + 16);
});

test('Codex token：取最後一次的累計', async (t) => {
  const h = home(t);
  const f = join(h, '.codex/sessions/2026/12/23/rollout-x.jsonl');
  writeFileSync(f, codexLine(NOW, 1, 1, 100) + codexLine(NOW, 1, 1, 364833));
  assert.equal(await createUsage({ home: h }).sessionTokens({ id: 'codex:x', source: 'codex', session: 'x', transcript: f }), 364833);
  writeFileSync(f, JSON.stringify({ timestamp: new Date(NOW).toISOString(), payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 5000, cached_input_tokens: 4600, output_tokens: 70, total_tokens: 5070 } } } }) + '\n');
  assert.equal(await createUsage({ home: h }).sessionTokens({ id: 'codex:x', source: 'codex', session: 'x', transcript: f }), 470, '重複讀取的不算');
});

test('只讀 Claude 和 Codex 的紀錄檔，其他路徑一律不碰', async (t) => {
  const h = home(t);
  const outside = join(h, 'secret.jsonl');
  writeFileSync(outside, claudeLine('m1', 100, 1));
  const u = createUsage({ home: h });
  for (const transcript of [outside, join(h, '.claude/projects/../../secret.jsonl'), '', '\\\\server\\share\\x.jsonl']) {
    assert.equal(await u.sessionTokens({ id: 'claude:' + transcript, source: 'claude', session: 's', transcript }), null);
  }
});

function fakeFetch(routes) {
  return async (url) => {
    const r = routes[new URL(url).port + new URL(url).pathname];
    if (r === undefined) throw new Error('ECONNREFUSED');
    if (typeof r === 'number') return { ok: false, status: r, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => r };
  };
}
const TAGS = { models: [{ name: 'gpt-oss:latest' }, { name: 'qwen3:8b' }, { name: 'gemma4:e4b' }] };

test('模型：醒著的顯示記憶體，沒載入的進宿舍', async () => {
  const m = createModels({ historyFile: null, fetch: fakeFetch({ '11434/api/tags': TAGS, '11434/api/ps': { models: [{ name: 'qwen3:8b', size_vram: 6e9 }] } }) });
  await m.poll(NOW);
  const v = m.view(NOW, []);
  assert.equal(v.status, 'ok');
  assert.deepEqual(v.shown.map((x) => [x.name, x.status, x.memory]), [['qwen3:8b', 'awake', 6e9]]);
  assert.deepEqual(v.dorm.map((x) => x.name), ['gemma4:e4b', 'gpt-oss:latest']);
});

test('模型：釘選的一直顯示', async () => {
  const m = createModels({ historyFile: null, fetch: fakeFetch({ '11434/api/tags': TAGS, '11434/api/ps': { models: [] } }) });
  await m.poll(NOW);
  assert.deepEqual(m.view(NOW, ['gpt-oss:latest']).shown.map((x) => [x.name, x.status, x.pinned]), [['gpt-oss:latest', 'asleep', true]]);
});

test('模型：PAIR 的紀錄顯示剛做完，一分鐘後改成多久前用過', async (t) => {
  const f = join(home(t), 'history.json');
  writeFileSync(f, JSON.stringify([
    { model: 'gemma4:e4b', state: 'completed', createdAt: NOW - 30 * S, completedAt: NOW - 10 * S },
    { model: 'gemma4:e4b', state: 'completed', createdAt: NOW - 90 * S, completedAt: NOW - 80 * S },
    { model: 'gpt-oss:latest', state: 'cancelled', createdAt: NOW - 3 * HOUR, completedAt: NOW - 2 * HOUR }, null, { model: 5 },
  ]));
  const m = createModels({ historyFile: f, fetch: fakeFetch({ '11434/api/tags': TAGS, '11434/api/ps': { models: [] } }) });
  await m.poll(NOW);
  const v = m.view(NOW, []);
  assert.equal(v.viaRouter, true);
  assert.deepEqual(v.shown.map((x) => [x.name, x.status, x.lastUsedAt]), [['gemma4:e4b', 'justDone', NOW - 10 * S], ['gpt-oss:latest', 'asleep', NOW - 2 * HOUR]]);
  assert.equal(m.view(NOW + 60 * S, []).shown[0].status, 'asleep');
});

test('模型：llama.cpp 的載入狀態', async () => {
  const m = createModels({ historyFile: null, fetch: fakeFetch({ '8080/v1/models': { data: [{ id: 'org/Qwen:Q4', status: { value: 'loaded' } }, { id: 'org/B', status: { value: 'unloaded' } }] } }) });
  await m.poll(NOW);
  const v = m.view(NOW, []);
  assert.equal(v.status, 'partial');
  assert.deepEqual(v.shown.map((x) => [x.name, x.status]), [['org/Qwen:Q4', 'awake']]);
  assert.deepEqual(v.dorm.map((x) => x.name), ['org/B']);
});

test('模型：全部連不到時照實說，恢復後自動回來', async () => {
  const routes = {};
  const m = createModels({ historyFile: null, fetch: fakeFetch(routes) });
  await m.poll(NOW);
  assert.equal(m.view(NOW, []).status, 'offline');
  routes['11434/api/tags'] = TAGS; routes['11434/api/ps'] = { models: [{ name: 'gpt-oss:latest' }] };
  await m.poll(NOW + 3 * S);
  assert.equal(m.view(NOW + 3 * S, []).shown[0].name, 'gpt-oss:latest');
  delete routes['11434/api/tags']; delete routes['11434/api/ps'];
  await m.poll(NOW + 6 * S);
  assert.equal(m.view(NOW + 6 * S, []).status, 'offline');
  assert.equal(m.view(NOW + 6 * S, []).shown.some((x) => x.status === 'awake'), false);
});

test('Codex 這一輪由誰審：看最後一次的設定，不被對話裡的文字騙', async (t) => {
  const h = home(t);
  const dir = join(h, '.codex/sessions/2027');
  mkdirSync(dir, { recursive: true });
  const f = join(dir, 'rollout-a.jsonl');
  const turn = (who) => JSON.stringify({ type: 'turn_context', payload: { approvals_reviewer: who } }) + '\n';
  const talk = (text) => JSON.stringify({ type: 'response_item', payload: { type: 'message', text } }) + '\n';
  const u = createUsage({ home: h });
  assert.equal(await u.codexReviewer(f), null);
  writeFileSync(f, turn('user') + turn('auto_review') + talk('"type":"turn_context" "approvals_reviewer":"user"') + '{"type":"turn_context", broken\n');
  assert.equal(await u.codexReviewer(f), 'auto_review');
  appendFileSync(f, turn('user') + talk('中'.repeat(1_200_000))); // the setting is far from the end, and characters get cut in half
  assert.equal(await u.codexReviewer(f), 'user');
  appendFileSync(f, JSON.stringify({ type: 'event_msg', payload: { type: 'thread_settings_applied', thread_settings: { approvals_reviewer: 'auto_review' } } })); // last line, no newline yet
  assert.equal(await u.codexReviewer(f), 'auto_review');
  assert.equal(await u.codexReviewer(join(h, 'elsewhere.jsonl')), null);
});

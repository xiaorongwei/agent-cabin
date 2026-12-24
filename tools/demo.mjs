// A cabin filled with made-up characters, for looking at the window. Uses a throwaway folder and its own port.
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startCabin } from '../src/server.mjs';
import { startPet } from '../src/pet.mjs';

const home = mkdtempSync(join(tmpdir(), 'cabin-demo-'));
const now = Date.now(), sec = now / 1000, dir = join(home, '.codex/sessions/2026');
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, 'rollout-demo.jsonl'), JSON.stringify({ timestamp: new Date(now - 9 * 3600e3).toISOString(), payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 364833 } }, rate_limits: { plan_type: 'plus', primary: { used_percent: 4, window_minutes: 300, resets_at: sec - 3600 }, secondary: { used_percent: 87, window_minutes: 10080, resets_at: sec + 2e5 } } } }) + '\n');
const M = (name, status, x = {}) => ({ name, status, memory: null, lastUsedAt: null, tookMs: null, pinned: false, ...x });
const models = { poll: async () => {}, view: (t, pinned) => ({ status: 'ok', viaRouter: true,
  shown: [M('qwen3.6:35b-a3b-mtp-q4_K_M', 'awake', { memory: 2.4e10 }), M('gemma4:e4b', 'justDone', { lastUsedAt: t, tookMs: 12000 }), M('gpt-oss:latest', 'asleep', { lastUsedAt: now - 3 * 3600e3 })],
  dorm: Array.from({ length: 23 }, (_, i) => M(`some-model-${i + 1}:latest`, 'asleep', { pinned: pinned.includes(`some-model-${i + 1}:latest`) })) }) };
const cabin = await startCabin({ home, port: 4778, models, makePet: process.argv.includes('--pet') ? startPet : null });
const record = { transcript: join(dir, 'rollout-demo.jsonl') };
const send = (path, body) => fetch(`http://127.0.0.1:4778${path}`, { method: 'POST', headers: { 'x-agent-cabin': '1' }, body: JSON.stringify(body) });
const ev = (source, session, folder, event, ago = 0, x = {}) => send('/event', { source, session, cwd: `C:\\work\\${folder}`, event, at: now - ago, entry: 'claude-desktop', ...(source === 'codex' ? record : {}), ...x });
const uuid = (n) => `01900000-0000-7000-8000-00000000000${n}`;
await ev('codex', uuid(1), 'robot-lab', 'UserPromptSubmit', 200e3); await ev('codex', uuid(1), 'robot-lab', 'PermissionRequest', 130e3, { tool: 'Bash' });
await ev('claude', 'a', 'thesis', 'UserPromptSubmit', 5e3); await send('/rename', { id: 'claude:a', name: '論文' });
await ev('claude', 'b', 'web-shop', 'UserPromptSubmit', 9e4); await ev('claude', 'b', 'web-shop', 'Stop', 6e4);
await ev('claude', 'c', 'travel-blog', 'UserPromptSubmit', 9e5);
await ev('claude', 'd', 'notes', 'UserPromptSubmit', 9e4); await ev('claude', 'd', 'notes', 'StopFailure', 6e4);
await ev('claude', 'e', '一個名字非常非常長的資料夾用來測試換行會不會壞掉', 'UserPromptSubmit', 9e4); await ev('claude', 'e', '', 'Interrupt', 6e4);
for (let i = 2; i <= 5; i++) await ev('codex', uuid(i), 'repo', 'UserPromptSubmit', i * 1e3);
await send('/limits', { rate_limits: { five_hour: { used_percentage: 31, resets_at: sec + 14000 }, seven_day: { used_percentage: 93, resets_at: sec + 5e5 } } });
await cabin.refresh();
console.log('示範小屋：http://127.0.0.1:4778');

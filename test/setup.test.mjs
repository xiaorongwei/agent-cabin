import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { install, status, uninstall } from '../src/setup.mjs';

test('test 資料夾只放測試：node --test 會執行裡面每個檔案，示範小屋放進來就永遠跑不完', () => {
  assert.deepEqual(readdirSync(import.meta.dirname).filter((f) => !f.endsWith('.test.mjs')), []);
});

const MINE = {
  model: 'opus',
  hooks: {
    PreToolUse: [{ matcher: 'Grep|Glob', hooks: [{ type: 'command', command: '~/.claude/hooks/gate' }] }],
    SessionStart: ['startup', 'resume'].map((matcher) => ({ matcher, hooks: [{ type: 'command', command: '~/.claude/hooks/reminder' }] })),
  },
  permissions: { allow: ['Bash(ls:*)'] }, note: '中文',
};
function home(t, { claude, codex } = {}) {
  const h = mkdtempSync(join(tmpdir(), 'cabin-setup-'));
  t.after(() => rmSync(h, { recursive: true, force: true }));
  mkdirSync(join(h, '.claude'));
  mkdirSync(join(h, '.codex'));
  if (claude !== undefined) writeFileSync(join(h, '.claude/settings.json'), claude);
  if (codex !== undefined) writeFileSync(join(h, '.codex/hooks.json'), codex);
  return { h, claude: () => readFileSync(join(h, '.claude/settings.json'), 'utf8'), codex: () => readFileSync(join(h, '.codex/hooks.json'), 'utf8') };
}

test('裝了再移除，設定檔一個字都不差', (t) => {
  const styles = [JSON.stringify(MINE, null, 2) + '\n', JSON.stringify(MINE, null, 2), JSON.stringify(MINE, null, 4).replaceAll('\n', '\r\n'), '\uFEFF' + JSON.stringify(MINE, null, '\t') + '\n'];
  for (const text of styles) {
    const f = home(t, { claude: text });
    install({ home: f.h });
    assert.notEqual(f.claude(), text);
    uninstall({ home: f.h });
    assert.equal(f.claude(), text);
    assert.equal(existsSync(join(f.h, '.codex/hooks.json')), false);
  }
});

test('原本的 hooks 全部保留，而且排在前面', (t) => {
  const f = home(t, { claude: JSON.stringify(MINE) });
  install({ home: f.h });
  const now = JSON.parse(f.claude());
  assert.deepEqual(now.hooks.PreToolUse[0], MINE.hooks.PreToolUse[0]);
  assert.deepEqual(now.hooks.SessionStart.slice(0, 2), MINE.hooks.SessionStart);
  assert.deepEqual([now.model, now.permissions, now.note], [MINE.model, MINE.permissions, MINE.note]);
  for (const [event, groups] of Object.entries(now.hooks)) assert.equal(groups.at(-1).hooks[0].async, event === 'SessionEnd' ? undefined : true, event);
});

test('Codex 只給結束和中斷 3 秒，不能寫超過', (t) => {
  const f = home(t);
  install({ home: f.h });
  const { hooks } = JSON.parse(f.codex());
  for (const event of ['SessionEnd', 'Interrupt']) assert.equal(hooks[event][0].hooks[0].timeout, 3, event);
});

test('重複安裝不會越裝越多', (t) => {
  const f = home(t, { claude: JSON.stringify(MINE, null, 2) });
  for (let i = 0; i < 3; i++) install({ home: f.h });
  const s = status({ home: f.h });
  assert.deepEqual([s.claude, s.codex, s.statusLine], [s.expected.claude, s.expected.codex, true]);
  uninstall({ home: f.h });
  assert.equal(f.claude(), JSON.stringify(MINE, null, 2));
});

test('安裝後你自己又加的設定，移除時會留著', (t) => {
  const f = home(t, { claude: '{}' });
  install({ home: f.h });
  const d = JSON.parse(f.claude());
  d.hooks.Stop.push({ hooks: [{ type: 'command', command: 'my-own' }] });
  d.theme = 'dark';
  writeFileSync(join(f.h, '.claude/settings.json'), JSON.stringify(d));
  uninstall({ home: f.h });
  assert.deepEqual(JSON.parse(f.claude()), { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'my-own' }] }] }, theme: 'dark' });
});

test('已經有狀態列就不動它', (t) => {
  const f = home(t, { claude: JSON.stringify({ statusLine: { type: 'command', command: 'mine' } }) });
  const r = install({ home: f.h });
  assert.equal(JSON.parse(f.claude()).statusLine.command, 'mine');
  assert.equal(r.notes.length, 1);
  uninstall({ home: f.h });
  assert.equal(JSON.parse(f.claude()).statusLine.command, 'mine');
});

test('其中一個設定檔壞掉時，兩個都不動', (t) => {
  for (const [claude, codex] of [['{ broken', '{}'], ['{}', '{ broken'], ['[]', '{}'], ['{"hooks":[]}', '{}']]) {
    const f = home(t, { claude, codex });
    assert.throws(() => install({ home: f.h }), /沒有動它/);
    assert.deepEqual([f.claude(), f.codex()], [claude, codex]);
  }
});

test('改之前有備份', (t) => {
  const text = JSON.stringify(MINE);
  const f = home(t, { claude: text });
  const [b] = install({ home: f.h }).backups;
  assert.equal(readFileSync(b, 'utf8'), text);
  assert.equal(readdirSync(join(f.h, '.claude')).length, 1);
});

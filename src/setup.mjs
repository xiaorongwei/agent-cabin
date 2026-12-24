// Connects the cabin to Claude Code and Codex, and takes it out again.
//   node src/setup.mjs install | uninstall | status
// Only entries that run a file in ~/.agent-cabin/ are ever added or removed.
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HOOKS = join(dirname(fileURLToPath(import.meta.url)), '..', 'hooks');
const EVENTS = {
  claude: ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest', 'PermissionDenied', 'Notification', 'Stop', 'StopFailure', 'SessionEnd'],
  codex: ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PermissionRequest', 'Stop', 'Interrupt', 'SessionEnd'],
};
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export function paths(home) {
  return {
    dir: join(home, '.agent-cabin'),
    claude: join(home, '.claude', 'settings.json'),
    codex: join(home, '.codex', 'hooks.json'),
  };
}

function command(dir, file, arg) {
  const path = join(dir, file).replaceAll('\\', '/');
  return `node ${/\s/.test(path) ? `"${path}"` : path}${arg ? ` ${arg}` : ''}`;
}
const isOurs = (h) => typeof h?.command === 'string' && /[\\/]\.agent-cabin[\\/](notify|statusline)\.mjs/.test(h.command);

function load(file) {
  if (!existsSync(file)) return { data: {}, text: null, indent: 2 };
  const text = readFileSync(file, 'utf8');
  let data;
  try { data = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { throw new Error(`${file} 的格式有問題，讀不懂，所以沒有動它。`); }
  if (!isObject(data) || (data.hooks !== undefined && !isObject(data.hooks))) throw new Error(`${file} 的內容和預期不同，所以沒有動它。`);
  return { data, text, indent: /^\uFEFF?\{\r?\n([ \t]+)/.exec(text)?.[1] ?? 2 };
}
function store(file, { data, text, indent }) {
  let out = JSON.stringify(data, null, indent);
  if (text === null || text.endsWith('\n')) out += '\n';
  if (text?.includes('\r\n')) out = out.replaceAll('\n', '\r\n');
  if (text?.startsWith('\uFEFF')) out = `\uFEFF${out}`;
  if (out === text) return false;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.agent-cabin.tmp`, out);
  renameSync(`${file}.agent-cabin.tmp`, file);
  return true;
}

function removeOurs(data) {
  if (isObject(data.hooks)) {
    for (const [event, groups] of Object.entries(data.hooks)) {
      if (!Array.isArray(groups) || !groups.some((g) => Array.isArray(g?.hooks) && g.hooks.some(isOurs))) continue;
      const kept = groups.map((g) => (Array.isArray(g?.hooks) && g.hooks.some(isOurs) ? { ...g, hooks: g.hooks.filter((h) => !isOurs(h)) } : g)).filter((g) => !Array.isArray(g?.hooks) || g.hooks.length);
      if (kept.length) data.hooks[event] = kept; else delete data.hooks[event];
    }
  }
  if (isOurs(data.statusLine)) delete data.statusLine;
}

function backup(p, file, stamp) {
  if (!existsSync(file)) return null;
  const to = join(p.dir, 'backups', `${stamp}-${file.includes('.codex') ? 'codex-hooks' : 'claude-settings'}.json`);
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(file, to);
  return to;
}

export function install({ home = homedir(), now = new Date() } = {}) {
  const p = paths(home);
  const files = { claude: load(p.claude), codex: load(p.codex) }; // read both first: change nothing if either is unreadable
  const notes = [];
  const manifest = join(p.dir, 'installed.json');
  let had = null;
  try { had = JSON.parse(readFileSync(manifest, 'utf8')); } catch { /* first install */ }
  had ??= { claudeHooks: files.claude.data.hooks !== undefined, claudeFile: files.claude.text !== null, codexHooks: files.codex.data.hooks !== undefined, codexFile: files.codex.text !== null };

  mkdirSync(p.dir, { recursive: true });
  for (const f of ['notify.mjs', 'statusline.mjs']) copyFileSync(join(HOOKS, f), join(p.dir, f));
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const backups = [backup(p, p.claude, stamp), backup(p, p.codex, stamp)].filter(Boolean);
  writeFileSync(manifest, JSON.stringify(had));

  for (const who of ['claude', 'codex']) {
    const { data } = files[who];
    removeOurs(data);
    data.hooks ??= {};
    for (const event of EVENTS[who]) {
      // When a conversation ends the program quits at once and would cut off a background hook, so that one is waited for.
      const entry = { type: 'command', command: command(p.dir, 'notify.mjs', who), ...(event === 'SessionEnd' ? { timeout: 3 } : { async: true, timeout: event === 'Interrupt' ? 3 : 10 }) }; // Codex allows at most 3 seconds for Interrupt
      data.hooks[event] = [...(Array.isArray(data.hooks[event]) ? data.hooks[event] : []), { hooks: [entry] }];
    }
  }
  if (files.claude.data.statusLine === undefined) files.claude.data.statusLine = { type: 'command', command: command(p.dir, 'statusline.mjs') };
  else notes.push('你已經有自己的 Claude 狀態列，所以沒有動它；Claude 剩餘量不會更新。');
  store(p.claude, files.claude);
  store(p.codex, files.codex);
  return { backups, notes };
}

export function uninstall({ home = homedir(), now = new Date() } = {}) {
  const p = paths(home);
  const files = { claude: load(p.claude), codex: load(p.codex) };
  let had = {};
  try { had = JSON.parse(readFileSync(join(p.dir, 'installed.json'), 'utf8')); } catch { /* keep empty objects rather than guess */ }
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const backups = [];
  for (const who of ['claude', 'codex']) {
    const f = files[who];
    if (f.text === null) continue;
    const saved = backup(p, p[who], stamp);
    removeOurs(f.data);
    if (had[`${who}Hooks`] === false && isObject(f.data.hooks) && !Object.keys(f.data.hooks).length) delete f.data.hooks;
    if (had[`${who}File`] === false && !Object.keys(f.data).length) rmSync(p[who]); // we made this file, and nothing else is in it
    else store(p[who], f);
    backups.push(saved);
  }
  for (const f of ['notify.mjs', 'statusline.mjs', 'installed.json']) rmSync(join(p.dir, f), { force: true });
  return { backups, notes: [] };
}

export function status({ home = homedir() } = {}) {
  const p = paths(home);
  const count = (file) => Object.values(load(file).data.hooks ?? {}).flat().flatMap((g) => g?.hooks ?? []).filter(isOurs).length;
  return { claude: count(p.claude), codex: count(p.codex), statusLine: isOurs(load(p.claude).data.statusLine), expected: { claude: EVENTS.claude.length, codex: EVENTS.codex.length } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const what = process.argv[2];
    if (what === 'status') console.log(JSON.stringify(status(), null, 2));
    else if (what === 'install' || what === 'uninstall') {
      const r = (what === 'install' ? install : uninstall)();
      console.log(what === 'install' ? '裝好了。' : '移除好了，其他設定都沒動。');
      if (r.backups.length) console.log(`原本的設定備份在：\n${r.backups.map((b) => `  ${b}`).join('\n')}`);
      for (const n of r.notes) console.log(n);
      if (what === 'install') console.log('Codex 還要你按一次信任：打開 Codex，到 Settings > Hooks 確認。');
    } else { console.log('用法：node src/setup.mjs install | uninstall | status'); process.exitCode = 1; }
  } catch (e) { console.error(e.message); process.exitCode = 1; }
}

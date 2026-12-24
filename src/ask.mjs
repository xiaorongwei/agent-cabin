// Asks the official Claude Code and Codex programs on this computer how much of your plan is left.
// You sign in inside those programs. The cabin never sees or touches the sign-in.
import { execFile, spawn } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { makeWindow } from './usage.mjs';

const POWERSHELL = join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

// ---- finding the programs: each is [file, ...first arguments], or null ----
const folders = (env) => (env.PATH ?? env.Path ?? '').split(delimiter).filter(isAbsolute);
export function findClaude(env = process.env, home = homedir()) {
  const places = [...folders(env), join(home, '.local', 'bin'), ...(env.APPDATA ? [join(env.APPDATA, 'npm')] : []), ...(env.LOCALAPPDATA ? [join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links')] : [])];
  for (const dir of places) {
    for (const file of [join(dir, 'claude.exe'), join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe')]) if (existsSync(file)) return [file];
  }
  return null;
}
export function findCodex(env = process.env) {
  const bin = env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'OpenAI', 'Codex', 'bin') : null; // where the Codex app keeps it, one folder per version
  try {
    const found = readdirSync(bin).map((d) => join(bin, d, 'codex.exe')).filter(existsSync).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
    if (found.length) return [found[0]];
  } catch { /* no Codex app */ }
  for (const dir of [...folders(env), ...(env.APPDATA ? [join(env.APPDATA, 'npm')] : [])]) {
    if (existsSync(join(dir, 'codex.exe'))) return [join(dir, 'codex.exe')];
    const script = join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
    if (existsSync(script)) return [process.execPath, script];
  }
  return null;
}

// ---- Claude: "Current session: 35% used · 2h 48m of 5h · resets Dec 25, 5:50am (Asia/Taipei)" ----
function readTime(text, now) {
  const m = /^(?:([A-Z][a-z]{2})[a-z]* (\d{1,2})(?:, | at ))?(\d{1,2})(?::(\d{2}))? ?([ap])m$/i.exec(text ?? '');
  if (!m) return null;
  const hour = (Number(m[3]) % 12) + (m[5].toLowerCase() === 'p' ? 12 : 0), minute = Number(m[4] ?? 0);
  const d = new Date(now);
  d.setHours(hour, minute, 0, 0);
  if (m[1]) {
    const month = MONTHS.indexOf(m[1].toLowerCase());
    if (month < 0) return null;
    d.setMonth(month, Number(m[2]));
    if (d.getTime() < now - 180 * 86_400_000) d.setFullYear(d.getFullYear() + 1); // in December it may say January
  } else if (d.getTime() <= now) d.setDate(d.getDate() + 1);
  return d.getTime();
}
export function parseClaudeUsage(text, now) {
  const windows = [];
  for (const [minutes, name] of [[300, 'session'], [10080, 'week \\(all models\\)']]) {
    const m = new RegExp(`^Current ${name}: (\\d+(?:\\.\\d+)?)% used(.*)$`, 'm').exec(text ?? '');
    if (!m) continue;
    const resets = readTime(/· resets (.+?)(?: \([^()]*\))?\s*$/.exec(m[2])?.[1], now);
    if (resets) windows.push(makeWindow(minutes, Number(m[1]), resets / 1000));
    else if (Number(m[1]) === 0) windows.push(makeWindow(minutes, 0, now / 1000)); // nothing used yet, so nothing to reset
  }
  return windows.length ? { at: now, plan: null, windows } : null;
}

function run([file, ...first], args, { cwd, env, timeout }) {
  return new Promise((done) => {
    execFile(file, [...first, ...args], { cwd, env, timeout, windowsHide: true, maxBuffer: 1 << 22 }, (error, out) => done({ error, out })).stdin?.end();
  });
}
async function askClaude(command, { cwd, now }) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k === 'ANTHROPIC_API_KEY' || k.startsWith('CLAUDE_CODE_') || k === 'CLAUDECODE') delete env[k]; // the plan you signed in with, not an API key
  const { out } = await run(command, ['-p', '/usage', '--output-format', 'json', '--no-session-persistence', '--strict-mcp-config', '--settings', '{"disableAllHooks":true}', '--model', 'haiku', '--max-budget-usd', '0.01'], { cwd, env, timeout: 60_000 });
  let answer = null;
  try { answer = JSON.parse(out); } catch { /* an older version, or it stopped */ }
  const limits = parseClaudeUsage(answer?.result, now());
  if (limits) return { state: 'ok', limits };
  if (answer?.num_turns > 0 && !answer.is_error) return { state: 'old' }; // it took the command for a message to Claude: do not ask again
  const status = await run(command, ['auth', 'status'], { cwd, env, timeout: 20_000 });
  try { if (JSON.parse(status.out).loggedIn === false) return { state: 'login' }; } catch { /* fall through */ }
  return { state: answer ? 'unreadable' : 'failed' };
}

// ---- Codex: one question to its app server ----
function askCodex([file, ...first], { cwd, now }) {
  return new Promise((done) => {
    const child = spawn(file, [...first, 'app-server'], { cwd, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    let stop;
    const finish = (r) => { clearTimeout(stop); child.stdin.end(); done(r); setTimeout(() => child.kill(), 3000).unref(); };
    const send = (m) => child.stdin.write(`${JSON.stringify(m)}\n`);
    stop = setTimeout(() => finish({ state: 'failed' }), 30_000);
    child.on('error', () => finish({ state: 'failed' })).on('exit', () => finish({ state: 'failed' }));
    child.stdin.on('error', () => {});
    createInterface({ input: child.stdout }).on('line', (line) => {
      let m;
      try { m = JSON.parse(line); } catch { return; }
      if (m.id === 1) { send({ method: 'initialized' }); send({ id: 2, method: 'account/rateLimits/read' }); }
      if (m.id !== 2) return;
      if (m.error) return finish({ state: /auth|log ?in|sign ?in/i.test(m.error.message ?? '') ? 'login' : 'failed' });
      const r = m.result?.rateLimits;
      const windows = [r?.primary, r?.secondary].map((w) => makeWindow(w?.windowDurationMins, w?.usedPercent, w?.resetsAt)).filter(Boolean);
      finish(windows.length ? { state: 'ok', limits: { at: now(), plan: typeof r.planType === 'string' ? r.planType : null, windows } } : { state: 'unreadable' });
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'agent-cabin', title: 'Agent Cabin', version: '1' } } });
  });
}

// ---- a terminal window of its own, for signing in or installing ----
const quote = (s) => `'${s.replaceAll("'", "''")}'`;
export function terminalScript(title, lines) {
  return ['[Console]::OutputEncoding = [Text.Encoding]::UTF8', `$Host.UI.RawUI.WindowTitle = ${quote(title)}`, ...lines, "Write-Host ''", `[void](Read-Host ${quote('完成後按 Enter 關掉這個視窗，回到小屋')})`].join('\n');
}
function openTerminal(script) {
  const code = Buffer.from(script, 'utf16le').toString('base64');
  spawn('cmd.exe', ['/d', '/c', `start "" "${POWERSHELL}" -NoLogo -NoProfile -ExecutionPolicy Bypass -EncodedCommand ${code}`], { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true }).on('error', () => {}).unref();
}
const say = (text) => `Write-Host ${quote(text)} -ForegroundColor Cyan`;
const signIn = (command, args) => `& ${[...command, ...args].map(quote).join(' ')}`;

export function createAsker({ find = { claude: findClaude, codex: findCodex }, cwd = homedir(), open = openTerminal, now = Date.now } = {}) {
  return {
    /** Resolves to { state, limits? }. States: ok, missing, login, old, unreadable, failed. Never throws. */
    async read(who) {
      const command = find[who]();
      if (!command) return { state: 'missing' };
      try { return await (who === 'claude' ? askClaude : askCodex)(command, { cwd, now }); } catch { return { state: 'failed' }; }
    },
    login(who) {
      const command = find[who]();
      if (!command) return false;
      open(terminalScript('登入', who === 'claude' ? [say('這是官方的 Claude Code。請照畫面登入你的帳號。'), signIn(command, ['auth', 'login'])] : [say('這是官方的 Codex。請照畫面登入你的帳號。'), signIn(command, ['login'])]));
      return true;
    },
    install(who) {
      if (who !== 'claude') return false;
      open(terminalScript('安裝 Claude Code', [say('從 claude.ai 安裝官方的 Claude Code，裝好後接著登入。'), 'irm https://claude.ai/install.ps1 | iex', "& (Join-Path $env:USERPROFILE '.local\\bin\\claude.exe') auth login"]));
      return true;
    },
  };
}

// What the desktop shortcut runs: starts the cabin if it is not running yet, then opens its window.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const URL_ = 'http://127.0.0.1:4777/';
const here = dirname(fileURLToPath(import.meta.url));

async function isUp() {
  try { return (await (await fetch(`${URL_}health`, { signal: AbortSignal.timeout(1000) })).json()).app === 'agent-cabin'; } catch { return false; }
}

if (!await isUp()) {
  spawn(process.execPath, [join(here, 'server.mjs')], { detached: true, stdio: 'ignore', windowsHide: true, cwd: join(here, '..') }).unref();
  for (let i = 0; i < 40 && !await isUp(); i++) await sleep(250);
}
if (!await isUp()) {
  console.error('小屋打不開。可能是連接埠 4777 被別的程式用掉了。');
  await sleep(8000);
  process.exit(1);
}
if (!process.argv.includes('--no-window')) {
  const roots = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles].filter(Boolean);
  const browser = [...roots.map((r) => join(r, 'Microsoft/Edge/Application/msedge.exe')), ...roots.map((r) => join(r, 'Google/Chrome/Application/chrome.exe'))].find(existsSync);
  const [file, args] = browser ? [browser, [`--app=${URL_}`, '--window-size=1080,800']] : ['explorer.exe', [URL_]];
  spawn(file, args, { detached: true, stdio: 'ignore' }).unref();
}

// Runs the desktop characters (src/pet.ps1) with the PowerShell that comes with Windows. They live only as long as the cabin.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DRAW, tone } from '../public/characters.js';

const SCRIPT = fileURLToPath(new URL('./pet.ps1', import.meta.url));
const TONES = ['#3f7fc4', '#d4537e', '#7f77dd', '#e3a21a', '#4e9a50', '#c2543f']; // same as style.css
const PARTS = ['arm-up', 'm-open', 'p-check', 'e-happy', 'p-smoke', 'e-bad', 'e-open', 'm-smile', 'p-tea', 'p-laptop', 'p-ask', 'paws', 'e-calm'];
const WEARS = { ask: ['arm-up', 'm-open', 'e-open'], done: ['p-check', 'e-happy', 'm-open'], error: ['p-smoke', 'e-bad', 'm-smile'] };

export const dress = (p) => ({ ...p, text: p.text.replace('，', '，\n'), tone: TONES[tone(p.id)], hide: PARTS.filter((x) => !WEARS[p.pose].includes(x)) });
export const toLine = (msg) => `${JSON.stringify(msg).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}\n`;

/** Returns { show(people), close() }, or null where there is no Windows desktop. */
export function startPet({ onSeen, onGone }) {
  if (process.platform !== 'win32') return null;
  const exe = join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const child = spawn(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-File', SCRIPT], { windowsHide: true, stdio: ['pipe', 'pipe', process.env.AGENT_CABIN_DEBUG ? 'inherit' : 'ignore'] });
  let closing = false, last = '', rest = '';
  const gone = () => { if (!closing) { closing = true; onGone(); } };
  child.on('error', gone).on('exit', gone);
  child.stdin.on('error', () => {});
  child.stdout.setEncoding('utf8').on('data', (d) => {
    const lines = (rest + d).split('\n');
    rest = lines.pop();
    for (const line of lines) try { const { seen } = JSON.parse(line); if (typeof seen === 'string') onSeen(seen); } catch { /* not ours */ }
  });
  child.stdin.write(toLine({ drawings: { claude: DRAW.claude, codex: DRAW.codex }, labels: { go: '過去看', ok: '知道了' } }));
  return {
    show(people) {
      const line = toLine({ people: people.map(dress) });
      if (!closing && line !== last) child.stdin.write(last = line);
    },
    close() { closing = true; child.stdin.end(); },
  };
}

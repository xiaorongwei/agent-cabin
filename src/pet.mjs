// Runs the desktop characters (src/pet.ps1) with the PowerShell that comes with Windows. They live only as long as the cabin.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DRAW, tone } from '../public/characters.js';
import { quotaLine, tokenText } from '../public/words.js';

const SCRIPT = fileURLToPath(new URL('./pet.ps1', import.meta.url));
const TONES = ['#3f7fc4', '#d4537e', '#7f77dd', '#e3a21a', '#4e9a50', '#c2543f']; // same as style.css
const PARTS = ['arm-up', 'm-open', 'p-check', 'e-happy', 'p-smoke', 'e-bad', 'e-open', 'm-smile', 'p-tea', 'p-laptop', 'p-ask', 'paws', 'e-calm'];
const WEARS = { // same as style.css
  ask: ['arm-up', 'm-open', 'e-open'], seen: ['e-open', 'm-smile'], working: ['p-laptop', 'paws', 'e-open', 'm-smile'], idle: ['p-tea', 'e-calm', 'm-smile'],
  done: ['p-check', 'e-happy', 'm-open'], error: ['p-smoke', 'e-bad', 'm-smile'], lost: ['p-ask', 'e-open', 'm-smile'],
};
export const SIZES = [40, 50, 66];
const LABELS = { title: 'Agent 小屋', go: '過去看', ok: '知道了', open: '打開小屋', pets: '桌面寵物', size: '寵物大小', sizes: ['小', '中', '大'], away: '收起寵物', startup: '開機時自動執行', look: '自動檢查新版', quit: '結束小屋' };
const file = (path) => fileURLToPath(new URL(path, import.meta.url));

export function dress({ id, source, name, pose, text, label, link, tokens }, usage = {}) {
  const p = { id, source, name, pose, text: text?.replace('，', '，\n') ?? '', link, tone: TONES[tone(id)], hide: PARTS.filter((x) => !WEARS[pose].includes(x)) };
  const tip = [name, label, tokens == null ? '' : `用了 ${tokenText(tokens)} token`, usage[source] && quotaLine(source, usage[source], Date.now()), link ? '點一下過去看，按住可以搬' : '點一下打開小屋，按住可以搬'].filter(Boolean).join('\n');
  return { ...p, tip, key: JSON.stringify(p) }; // redrawn only when the key changes; the tip may change all the time
}
// On the desktop they walk, so they get feet.
const withFeet = (svg, color) => svg.replace('>', `><ellipse class="foot-a" cx="50" cy="146" rx="13" ry="6" fill="${color}"/><ellipse class="foot-b" cx="90" cy="146" rx="13" ry="6" fill="${color}"/>`);
export const toLine = (msg) => `${JSON.stringify(msg).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}\n`;

const EXE = join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
// Windows blocks script files by default, and downloaded ones even more. Bypass counts for this one process only and changes no setting.
export const PET_COMMAND = [EXE, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT]];

/** Returns { show(people, on, usage, news), call(person), close() }, or null where there is no Windows desktop. */
export function startPet({ size = SIZES[1], onSeen, onOpen = () => {}, onSwitch = () => {}, onSize = () => {}, onUpdate = () => {}, onLook = () => {}, onQuit = () => {}, onGone }) {
  if (process.platform !== 'win32') return null;
  const child = spawn(...PET_COMMAND, { windowsHide: true, stdio: ['pipe', 'pipe', process.env.AGENT_CABIN_DEBUG ? 'inherit' : 'ignore'] });
  let closing = false, last = '', rest = '';
  const gone = () => { if (!closing) { closing = true; onGone(); } };
  const send = (line) => { if (!closing) child.stdin.write(line); };
  child.on('error', gone).on('exit', gone);
  child.stdin.on('error', () => {});
  child.stdout.setEncoding('utf8').on('data', (d) => {
    const lines = (rest + d).split('\n');
    rest = lines.pop();
    for (const line of lines) {
      let m;
      try { m = JSON.parse(line); } catch { continue; } // not ours
      if (typeof m?.seen === 'string') onSeen(m.seen);
      if (typeof m?.on === 'boolean') onSwitch(m.on);
      if (Number.isFinite(m?.size)) onSize(m.size);
      if (m?.open) onOpen();
      if (m?.update) onUpdate();
      if (typeof m?.look === 'boolean') onLook(m.look);
      if (m?.quit) onQuit();
    }
  });
  send(toLine({ drawings: { claude: withFeet(DRAW.claude, '#A8512C'), codex: withFeet(DRAW.codex, '#2F8F7A') }, labels: LABELS, size, sizes: SIZES,
    start: { exe: process.execPath, args: `"${file('./launch.mjs')}" --no-window`, dir: file('..'), icon: file('../public/icon.ico') } }));
  return {
    show(people, on = true, usage = {}, news = {}) {
      const now = Date.now(), apps = Object.keys(usage);
      const quota = { tip: apps.map((a) => quotaLine(a, usage[a], now)).join('\n').slice(0, 63), lines: apps.map((a) => quotaLine(a, usage[a], now, true)) }; // Windows allows 63 characters
      const line = toLine({ people: people.map((p) => dress(p, usage)), on, quota, update: news.version ? `更新到 ${news.version}…` : '', look: news.look ?? null });
      if (line !== last) send(last = line);
    },
    /** Rings. With a person, also shows a Windows notification, for when nobody is on the desktop to say it. */
    call(person) { send(toLine({ ring: !person, tell: person && { name: person.name, text: person.text } })); },
    close() { closing = true; child.stdin.end(); },
  };
}

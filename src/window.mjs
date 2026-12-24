// Opens the cabin window: Edge or Chrome without the browser bars, or the default browser if neither is here.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export function openWindow(url) {
  const roots = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles].filter(Boolean);
  const browser = [...roots.map((r) => join(r, 'Microsoft/Edge/Application/msedge.exe')), ...roots.map((r) => join(r, 'Google/Chrome/Application/chrome.exe'))].find(existsSync);
  const [file, args] = browser ? [browser, [`--app=${url}`, '--window-size=1080,800']] : ['explorer.exe', [url]];
  spawn(file, args, { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
}

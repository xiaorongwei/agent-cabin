// Looks on GitHub for a newer cabin, and puts it in place when you say so. Never by itself.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cp } from 'node:fs/promises'; // cpSync ends the whole program when a folder has a Chinese name
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const SOURCE = {
  info: 'https://raw.githubusercontent.com/xiaorongwei/agent-cabin/main/package.json',
  zip: 'https://github.com/xiaorongwei/agent-cabin/archive/refs/heads/main.zip',
  git: 'https://github.com/xiaorongwei/agent-cabin.git',
};
const TAR = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'); // part of Windows, and it opens zip files

const numbers = (v) => (typeof v === 'string' && /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(v) ? v.split('.').map(Number) : null);
export function isNewer(a, b) {
  const x = numbers(a), y = numbers(b);
  if (!x || !y) return false;
  const i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i] > y[i];
}
export function readInfo(root) {
  const { version, news } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  return { version, news };
}

function run(file, args, { cwd, env, timeout = 120_000 } = {}) {
  return new Promise((ok, fail) => {
    execFile(file, args, { cwd, timeout, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env } }, (e, out) => (e ? fail(e) : ok(out.trim())));
  });
}
class Refused extends Error {} // its message is for the person at the window

/** Opens the cabin in that folder once, with an empty home and no window, to see that it works on this computer. */
export async function tryOut(root) {
  const home = mkdtempSync(join(tmpdir(), 'agent-cabin-try-'));
  const code = `const { startCabin } = await import(${JSON.stringify(pathToFileURL(join(root, 'src', 'server.mjs')).href)});
    const c = await startCabin({ home: ${JSON.stringify(home)}, port: 0, models: { poll: async () => {}, view: () => ({ status: 'ok', shown: [], dorm: [] }) }, updater: null });
    const r = await fetch('http://127.0.0.1:' + c.port + '/health');
    process.exit((await r.json()).app === 'agent-cabin' ? 0 : 1);`;
  try { await run(process.execPath, ['--input-type=module', '-e', code], { cwd: root, timeout: 30_000 }); } catch {
    throw new Refused('新版在這台電腦打不開，所以留在原本的版本。');
  } finally { rmSync(home, { recursive: true, force: true }); }
}

async function byGit(root, source, check) {
  const git = (...args) => run('git', ['-C', root, '-c', 'user.name=agent-cabin', '-c', 'user.email=agent-cabin@localhost', ...args]);
  let old;
  try { old = await git('rev-parse', 'HEAD'); } catch { throw new Refused('小屋是用 git 下載的，但這台電腦找不到 git，所以沒辦法更新。'); }
  try { await git('fetch', '--quiet', source.git, 'main'); } catch { throw new Refused('下載失敗。請檢查網路，再試一次。'); }
  const next = await git('rev-parse', 'FETCH_HEAD');
  const mine = await git('status', '--porcelain', '--untracked-files=no') !== '';
  if (mine) await git('stash', 'push', '--quiet', '--message', 'agent-cabin update'); // your own changes, kept until the very end
  try {
    try { await git('merge', '--quiet', '--ff-only', next); } catch { throw new Refused('這個資料夾有自己的檔案或版本紀錄，和新版對不上，所以沒有更新。'); }
    if (mine) {
      try { await git('stash', 'apply', '--quiet'); } catch { throw new Refused('你自己改過的程式和新版改到同一個地方，所以沒有更新。你的改動都還在。'); }
    }
    await check(root);
  } catch (e) {
    await git('reset', '--quiet', '--hard', old);
    if (mine) await git('stash', 'pop', '--quiet');
    throw e;
  }
  if (mine) await git('stash', 'drop', '--quiet');
}

async function byZip(root, source, check) {
  const work = mkdtempSync(join(tmpdir(), 'agent-cabin-new-'));
  try {
    const zip = join(work, 'cabin.zip'), files = join(work, 'files');
    try {
      const res = await fetch(source.zip, { signal: AbortSignal.timeout(120_000) });
      if (!res.ok) throw new Error(String(res.status));
      writeFileSync(zip, Buffer.from(await res.arrayBuffer()));
      mkdirSync(files);
      await run(TAR, ['-xf', zip, '-C', files]);
    } catch { throw new Refused('下載失敗。請檢查網路，再試一次。'); }
    const fresh = join(files, readdirSync(files)[0] ?? '');
    if (!existsSync(join(fresh, 'src', 'server.mjs'))) throw new Refused('下載的內容不完整，所以沒有更新。');
    await check(fresh);
    // The version number goes last: if anything stops us halfway, the cabin still knows it has to update.
    for (const name of readdirSync(fresh).sort((a, b) => (a === 'package.json') - (b === 'package.json'))) await cp(join(fresh, name), join(root, name), { recursive: true });
  } finally { rmSync(work, { recursive: true, force: true }); }
}

export function createUpdater({ root = ROOT, source = SOURCE, home = homedir(), check = tryOut } = {}) {
  const { version } = readInfo(root);
  return {
    version,
    /** Resolves to { version, news } when GitHub has a newer one, otherwise null. Throws without a connection. */
    async look() {
      const res = await fetch(source.info, { signal: AbortSignal.timeout(15_000), headers: { 'cache-control': 'no-cache' } });
      if (!res.ok) throw new Error(`GitHub ${res.status}`);
      const next = await res.json();
      if (!isNewer(next?.version, version)) return null;
      return { version: next.version, news: (Array.isArray(next.news) ? next.news : []).filter((n) => typeof n === 'string').slice(0, 6).map((n) => n.slice(0, 200)) };
    },
    /** Puts the new version in place. Throws an Error whose message can be shown, with everything as it was. */
    async apply() {
      try {
        await (existsSync(join(root, '.git')) ? byGit : byZip)(root, source, check);
      } catch (e) { throw e instanceof Refused ? e : new Error('更新到一半出錯，請再試一次。', { cause: e }); }
      // The notifications of Claude and Codex may have changed too. Files that stay the same are not written, so Codex keeps trusting them.
      if (!existsSync(join(home, '.agent-cabin', 'installed.json'))) return;
      try { await run(process.execPath, [join(root, 'src', 'setup.mjs'), 'install'], { cwd: root, env: { USERPROFILE: home, HOME: home } }); } catch { /* the old ones keep working */ }
    },
  };
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cp } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, createUpdater, isNewer, tryOut } from '../src/update.mjs';

const windows = process.platform === 'win32';
let hasGit = true;
try { execFileSync('git', ['--version'], { stdio: 'ignore' }); } catch { hasGit = false; }
const read = (...p) => readFileSync(join(...p), 'utf8');
const versionIn = (dir) => JSON.parse(read(dir, 'package.json')).version;
function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cabin-更新-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function write(dir, version, server = 'line 1\nline 2\nline 3\nline 4\nline 5\nline 6\nline 7\n') {
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ version, news: ['比較快', 7, 'x'.repeat(500)] }));
  writeFileSync(join(dir, 'src', 'server.mjs'), server);
  writeFileSync(join(dir, '使用說明.md'), `說明 ${version}`);
  return dir;
}
async function serve(t, files) {
  const server = createServer((req, res) => { const body = files[req.url]; res.writeHead(body ? 200 : 404).end(body); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
}

test('只有比較新的版本才算新版', () => {
  assert.deepEqual([['0.2.0', '0.1.9'], ['0.10.0', '0.9.0'], ['1.0.0', '0.9.9']].map(([a, b]) => isNewer(a, b)), [true, true, true]);
  assert.deepEqual([['0.2.0', '0.2.0'], ['0.1.9', '0.2.0'], ['x', '0.1.0'], ['1.0', '0.1.0'], [undefined, '0.1.0'], ['1.0.0; rm', '0.1.0']].map(([a, b]) => isNewer(a, b)), [false, false, false, false, false, false]);
});

test('看得到新版和改了什麼；一樣新就不說；連不上會丟出錯誤', async (t) => {
  const root = write(temp(t), '0.2.0');
  const at = await serve(t, { '/new': JSON.stringify({ version: '0.3.0', news: ['比較快', 7, 'x'.repeat(500)] }), '/same': JSON.stringify({ version: '0.2.0' }) });
  const look = (path) => createUpdater({ root, source: { info: at + path } }).look();
  assert.deepEqual(await look('/new'), { version: '0.3.0', news: ['比較快', 'x'.repeat(200)] });
  assert.equal(await look('/same'), null);
  await assert.rejects(look('/gone'));
});

test('下載版：換成新版，自己的檔案留著；試開失敗就什麼都不動', { skip: !windows }, async (t) => {
  const dir = temp(t), root = write(join(dir, 'me'), '0.2.0', 'old');
  writeFileSync(join(root, '我的筆記.txt'), 'mine');
  write(join(dir, 'made', 'agent-cabin-main'), '0.3.0', 'new');
  execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-a', '-cf', join(dir, 'a.zip'), '-C', join(dir, 'made'), 'agent-cabin-main']);
  const at = await serve(t, { '/a.zip': readFileSync(join(dir, 'a.zip')), '/bad.zip': 'not a zip' });
  const updater = (zip, check) => createUpdater({ root, home: dir, source: { zip: at + zip }, check });

  await assert.rejects(updater('/gone.zip', async () => {}).apply(), /下載失敗/);
  await assert.rejects(updater('/bad.zip', async () => {}).apply(), /下載失敗/);
  await assert.rejects(updater('/a.zip', async () => { throw new Error('boom'); }).apply());
  assert.deepEqual([versionIn(root), read(root, 'src/server.mjs')], ['0.2.0', 'old']);

  await updater('/a.zip', async (fresh) => assert.equal(versionIn(fresh), '0.3.0')).apply();
  assert.deepEqual([versionIn(root), read(root, 'src/server.mjs'), read(root, '使用說明.md'), read(root, '我的筆記.txt')], ['0.3.0', 'new', '說明 0.3.0', 'mine']);
});

test('git 版：保留自己改過的程式；改到同一個地方或試開失敗，就完全回到原本的樣子', { skip: !hasGit }, async (t) => {
  const dir = temp(t), official = write(join(dir, 'official'), '0.2.0');
  const git = (at, ...args) => execFileSync('git', ['-C', at, '-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'core.autocrlf=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  git(official, 'init', '-q', '-b', 'main');
  git(official, 'add', '-A');
  git(official, 'commit', '-qm', 'one');
  const clone = (name) => { execFileSync('git', ['-c', 'core.autocrlf=false', 'clone', '-q', official, join(dir, name)], { stdio: 'ignore' }); git(join(dir, name), 'config', 'core.autocrlf', 'false'); return join(dir, name); };
  const [plain, other, same, broken] = ['plain', 'other', 'same', 'broken'].map(clone);
  write(official, '0.3.0', 'line 1\nline 2 is new\nline 3\nline 4\nline 5\nline 6\nline 7\n');
  git(official, 'commit', '-qam', 'two');
  const apply = (root, check = async () => {}) => createUpdater({ root, home: dir, source: { git: official }, check }).apply();

  await apply(plain);
  assert.equal(versionIn(plain), '0.3.0');

  const mine = 'line 1\nline 2\nline 3\nline 4\nline 5\nline 6\nline 7 is mine\n';
  writeFileSync(join(other, 'src', 'server.mjs'), mine);
  writeFileSync(join(other, 'src', 'dashboard.mjs'), 'mine too');
  await apply(other);
  assert.deepEqual([versionIn(other), read(other, 'src/server.mjs'), read(other, 'src/dashboard.mjs')], ['0.3.0', 'line 1\nline 2 is new\nline 3\nline 4\nline 5\nline 6\nline 7 is mine\n', 'mine too']);
  assert.equal(git(other, 'stash', 'list'), '');

  const clash = 'line 1\nline 2 is mine\nline 3\nline 4\nline 5\nline 6\nline 7\n';
  writeFileSync(join(same, 'src', 'server.mjs'), clash);
  await assert.rejects(apply(same), /改到同一個地方/);
  writeFileSync(join(broken, 'src', 'server.mjs'), mine);
  await assert.rejects(apply(broken, async () => { throw new Error('boom'); }));
  for (const [root, text] of [[same, clash], [broken, mine]]) {
    assert.deepEqual([versionIn(root), read(root, 'src/server.mjs'), git(root, 'stash', 'list'), git(root, 'status', '--porcelain')], ['0.2.0', text, '', 'M src/server.mjs']);
  }
});

test('換上去之前真的試開一次：好的會過，壞的會擋下來', async (t) => {
  const good = temp(t);
  for (const d of ['src', 'public', 'package.json']) await cp(join(ROOT, d), join(good, d), { recursive: true });
  await tryOut(good);
  writeFileSync(join(good, 'src', 'server.mjs'), `${read(good, 'src/server.mjs')}\n<<<<<<< oops\n`);
  await assert.rejects(tryOut(good), /打不開/);
  assert.equal(existsSync(join(good, '.agent-cabin')), false);
});

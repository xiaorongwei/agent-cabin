import { draw } from './characters.js';
import { APP, LOW, ago, lowQuota, tokenText, when } from './words.js';

const MAX_PEOPLE = 8;
const REMIND_AFTER = 5 * 60_000;
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };

let view = null;
let muted = false;
const me = crypto.randomUUID(); // lets the cabin know which window you are looking at
let openCard = null;
const reminded = new Map(); // waiting request -> how many times we called you
const quotaWarned = new Set(JSON.parse(localStorage.getItem('quotaWarned') || '[]'));

// ---- words ----
const size = (b) => `${(b / 1e9).toFixed(1)} GB`;
function doing(s) {
  if (s.status === 'waiting') return s.acked ? '你看過了，還沒處理' : Date.now() - s.waitingSince < 60_000 ? '剛開始等你' : `已經等了 ${ago(Date.now() - s.waitingSince)}`;
  return { working: '工作中', done: '做完了', idle: '閒著', error: '出錯了', lost: `${ago(Date.now() - s.lastAt)}沒消息` }[s.status];
}
function modelDoing(m) {
  if (m.status === 'awake') return m.memory ? `醒著，用 ${size(m.memory)}` : '醒著';
  if (m.status === 'justDone') return m.tookMs ? `剛做完，花 ${Math.max(1, Math.round(m.tookMs / 1000))} 秒` : '剛做完';
  if (m.lastUsedAt) return `${ago(Date.now() - m.lastUsedAt)}前用過`;
  return view.models.viaRouter ? '沒有使用紀錄' : '睡覺';
}

// ---- talking to the cabin ----
const post = (path, body) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-agent-cabin': '1' }, body: JSON.stringify(body) }).catch(() => toast('小屋沒有回應，請再試一次。'));

let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 4500);
}

// ---- calling you ----
let audio;
addEventListener('pointerdown', () => { audio ??= new AudioContext(); audio.resume(); });
function ring() {
  if (muted || !audio) return;
  [[660, 0], [880, 0.16]].forEach(([f, t]) => {
    const o = audio.createOscillator(), g = audio.createGain(), at = audio.currentTime + t;
    o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(0.18, at + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, at + 0.35);
    o.connect(g).connect(audio.destination);
    o.start(at);
    o.stop(at + 0.4);
  });
}
function call(title, body, tag, link, onDesktop = false) {
  ring();
  if (onDesktop || muted || !('Notification' in window) || Notification.permission !== 'granted') return;
  const n = new Notification(title, { body, tag, renotify: true, icon: '/icon.svg', silent: true });
  n.onclick = () => { window.focus(); if (link) location.href = link; n.close(); };
}
function remind(first) {
  const alive = new Set();
  for (const s of view.sessions) {
    if (s.status !== 'waiting') continue;
    const key = `${s.id}@${s.waitingSince}`;
    alive.add(key);
    const times = reminded.get(key) ?? 0;
    const old = Date.now() - s.waitingSince >= REMIND_AFTER;
    if (s.acked) { reminded.set(key, 2); continue; }
    if (first && !times && !old) { reminded.set(key, 1); continue; } // already there when the window opened
    if (times === 0 || (times === 1 && old)) {
      reminded.set(key, times === 0 && !old ? 1 : 2);
      call(`${s.name} 在等你`, s.waitingFor === 'question' ? `${APP[s.source]} 有問題要問你` : `${APP[s.source]} 要你審核`, s.id, s.link, view.desk === 'on'); // the character itself is already telling you
    }
  }
  for (const k of reminded.keys()) if (!alive.has(k)) reminded.delete(k);

  for (const [who, u] of Object.entries(view.usage)) {
    for (const w of u?.windows ?? []) {
      const key = `${who}|${w.label}|${w.resetsAt}`;
      if (w.state !== 'ok' || w.left >= LOW || quotaWarned.has(key)) continue;
      quotaWarned.add(key);
      localStorage.setItem('quotaWarned', JSON.stringify([...quotaWarned].slice(-20)));
      if (first) continue; // the board in front of you already says it
      const { name, text } = lowQuota(who, w);
      call(name, text, key, null);
    }
  }
}

// ---- drawing ----
function reconcile(list, items, make, update) {
  const have = new Map([...list.children].map((n) => [n.dataset.id, n]));
  items.forEach((item, i) => {
    const id = item.id ?? item.name;
    let n = have.get(id);
    if (!n) { n = make(item); n.dataset.id = id; }
    have.delete(id);
    update(n, item);
    if (list.children[i] !== n) list.insertBefore(n, list.children[i] ?? null);
  });
  for (const n of have.values()) n.remove();
}
const setText = (n, t) => { if (n.textContent !== t) n.textContent = t; };

function go(s) {
  post('/seen', { id: s.id });
  if (!s.link) toast(`「${s.name}」在終端機裡，請自己切過去。`);
}
function makePerson(s) {
  const main = el(s.link ? 'a' : 'button', { className: 'main' }, draw(s.source, s.id), el('span', { className: 'tag' }, el('span', { className: 'name' }), el('span', { className: 'say' })));
  const li = el('li', { className: 'person' }, el('span', { className: 'bubble' }), main, el('button', { className: 'info', type: 'button', textContent: '⋯' }));
  main.addEventListener('click', () => go(view.sessions.find((x) => x.id === s.id) ?? s));
  li.querySelector('.info').addEventListener('click', () => showPerson(s.id));
  return li;
}
function updatePerson(li, s) {
  li.dataset.status = s.status;
  li.classList.toggle('acked', s.acked);
  const main = li.querySelector('.main');
  if (s.link && main.tagName === 'A' && main.getAttribute('href') !== s.link) main.href = s.link;
  setText(li.querySelector('.name'), s.name);
  setText(li.querySelector('.say'), s.status === 'waiting' || s.status === 'lost' ? doing(s) : `${APP[s.source]}，${doing(s)}`);
  setText(li.querySelector('.bubble'), s.acked ? '等你處理' : s.waitingFor === 'question' ? '有問題問你' : '等你審核');
  li.querySelector('.info').setAttribute('aria-label', `${s.name} 的資料`);
}
function makeModel(m) {
  const main = el('button', { className: 'main', type: 'button' }, draw('model', m.name), el('span', { className: 'tag' }, el('span', { className: 'name' }), el('span', { className: 'say' })));
  main.addEventListener('click', () => showModel(m.name));
  return el('li', { className: 'person' }, main);
}
function updateModel(li, m) {
  li.dataset.status = m.status;
  setText(li.querySelector('.name'), m.name.replace(/^.*\//, '').replace(/:latest$/, ''));
  setText(li.querySelector('.say'), modelDoing(m));
}
function drawBoard(box, name, u) {
  const age = u ? Date.now() - u.at : 0;
  const parts = [el('header', {}, el('h3', { textContent: name }), el('small', { textContent: !u ? '' : age < 120_000 ? '剛剛更新' : `${ago(age)}前的資料` }))];
  if (!u) parts.push(el('p', { className: 'quota detail', textContent: '剩餘量：不知道。' }));
  for (const w of u?.windows ?? []) {
    const bar = el('i');
    bar.style.width = `${w.left ?? 0}%`;
    const kind = w.state === 'reset' ? ' was-reset' : w.left < LOW ? ' empty-soon' : w.left < 20 ? ' low' : '';
    parts.push(el('div', { className: `quota${kind}` },
      el('div', { className: 'line' }, el('span', { textContent: w.label }), el('strong', { textContent: w.state === 'reset' ? '已重置' : `剩 ${w.left}%` })),
      el('div', { className: 'bar', ariaHidden: 'true' }, bar),
      el('p', { className: 'detail', textContent: w.state === 'reset' ? '下次使用後更新' : `已用 ${w.used}%，${when(w.resetsAt)} 重置` })));
  }
  box.replaceChildren(...parts);
}

// ---- what is left of a plan, from the official programs ----
const ASK = {
  idle: '正在問…', asking: '正在問…', ok: '自動更新中', missing: '找不到官方程式', login: '要先登入', old: '官方程式太舊', unreadable: '看不懂回答', failed: '這次沒問到',
};
const OFFICIAL = { claude: 'Claude Code', codex: 'Codex' };
function drawAsk(who) {
  const a = view.ask?.[who], b = $(`ask-${who}`);
  b.hidden = !a;
  if (!a) return;
  setText(b, a.on || a.state === 'old' ? ASK[a.state] : view.usage[who] ? '自動更新剩餘量' : '顯示剩餘量');
  b.classList.toggle('quiet', a.on && a.state === 'ok');
}
function showAsk(who) {
  openCard = () => showAsk(who);
  const a = view.ask[who], app = OFFICIAL[who];
  const button = (text, first, act) => { const b = el('button', { type: 'button', className: first ? 'first' : '', textContent: text }); b.addEventListener('click', act); return b; };
  const start = (text) => button(text, true, () => post('/ask', { who, on: true }));
  const stop = button('停止顯示', false, () => { post('/ask', { who, on: false }); $('card').close(); });
  const opened = () => toast('已經打開一個終端機視窗，照著上面做就好。');
  const say = (...lines) => lines.map((t) => el('p', { className: 'explain', textContent: t }));
  const [text, ...buttons] = a.state === 'old' ? [say(`這台電腦的 ${app} 太舊，不會報剩餘量，所以已經停止。更新它之後再試一次。`), start('再試一次')]
    : !a.on ? [say(`小屋會請這台電腦上官方的 ${app} 報剩餘量，每 10 分鐘一次。不送訊息，也不花額度。`, `要登入的話，是在官方的 ${app} 裡登入，小屋看不到你的密碼和登入資料。不想用了，隨時可以停止。`), start('同意，開始顯示')]
    : a.state === 'login' ? [say(`要先在官方的 ${app} 登入一次。按下去會打開它的視窗，登入完這裡會自己更新。`), button('打開登入', true, () => { post('/signin', { who }); opened(); }), stop]
    : a.state === 'missing' && who === 'claude' ? [say('這台電腦還沒有官方的 Claude Code，桌面版不算。按下去會打開終端機，從 claude.ai 安裝，然後請你登入。'), button('安裝並登入', true, () => { post('/install', { who }); opened(); }), stop]
    : a.state === 'missing' ? [say('這台電腦找不到 Codex。先安裝並打開一次 Codex，再回來試。'), start('再試一次'), stop]
    : a.state === 'unreadable' ? [say(`${app} 有回答，但小屋看不懂，可能是它改版了。等小屋更新後就會好。`), start('再試一次'), stop]
    : a.state === 'failed' ? [say('這次沒有問到，可能是網路或官方程式剛好在忙。半小時後會自己再試。'), start('再試一次'), stop]
    : a.state === 'ok' ? [say(`官方的 ${app} 每 10 分鐘報一次剩餘量。`), stop]
    : [say(`正在問官方的 ${app}，大約幾秒鐘…`), stop];
  showCard(`${APP[who]} 剩餘量`, ...text, el('div', { className: 'choices' }, ...buttons));
}
for (const who of ['claude', 'codex']) $(`ask-${who}`).addEventListener('click', () => showAsk(who));

// ---- how often you were asked ----
const COUNT_DAYS = 7;
const total = (d, kind) => d.claude[kind] + d.codex[kind];
const sum = (days, kind) => days.reduce((n, d) => n + total(d, kind), 0);
function showAsked() {
  openCard = showAsked;
  const days = view.asked.slice(-COUNT_DAYS);
  showCard('找過你幾次',
    el('p', { className: 'note', textContent: view.asked.length >= COUNT_DAYS ? '已經數滿 7 天。審核很多的話，就值得在小屋加上同意和拒絕按鈕。' : `數了 ${days.length} 天，滿 7 天再決定要不要加上同意和拒絕按鈕。` }),
    el('ul', { className: 'rows' }, ...days.toReversed().map((d) => row(`${Number(d.day.slice(5, 7))}/${Number(d.day.slice(8))}`, `審核 ${total(d, 'approval')} 次（Claude ${d.claude.approval}，Codex ${d.codex.approval}），問題 ${total(d, 'question')} 次`, ''))),
    el('p', { className: 'note', textContent: '只算小屋開著的時候，沒開的日子不列。只記次數，不記內容。' }));
}
$('asked').addEventListener('click', showAsked);

function render() {
  if (!view) return;
  const { sessions, models, usage } = view;
  const waiting = sessions.filter((s) => s.status === 'waiting').length;
  const working = sessions.filter((s) => s.status === 'working').length;
  const text = [waiting && `${waiting} 個等你`, working && `${working} 個工作中`].filter(Boolean).join('，') || (sessions.length ? '目前沒有人在忙' : '');
  setText($('summary'), text);
  $('summary').classList.toggle('urgent', waiting > 0);
  document.title = waiting ? `(${waiting}) 等你 · Agent 小屋` : 'Agent 小屋';

  drawBoard($('usage-claude'), 'Claude', usage.claude);
  drawBoard($('usage-codex'), 'Codex', usage.codex);
  drawAsk('claude');
  drawAsk('codex');
  reconcile($('people'), sessions.slice(0, MAX_PEOPLE), makePerson, updatePerson);
  $('empty').hidden = sessions.length > 0;
  $('more').hidden = sessions.length <= MAX_PEOPLE;
  setText($('more'), `還有 ${sessions.length - MAX_PEOPLE} 個`);

  const days = view.asked.slice(-COUNT_DAYS);
  $('asked').hidden = !days.length;
  setText($('asked'), `找過你：審核 ${sum(days, 'approval')} 次，問題 ${sum(days, 'question')} 次（數了 ${days.length} 天）`);

  setText($('lab-note'), models.status === 'loading' ? '正在找模型…' : models.status === 'offline' ? '連不到 Ollama，模型的狀態可能不是最新的。'
    : models.status === 'partial' ? '連不到 Ollama，只看得到另一個引擎的模型。' : models.viaRouter ? 'PAIR 等模型做完才會回報，所以看不到「正在回答」。' : '');
  reconcile($('models'), models.shown, makeModel, updateModel);
  $('dorm').hidden = !models.dorm.length;
  setText($('dorm'), `宿舍：其他 ${models.dorm.length} 個模型`);
}

// ---- cards ----
function showCard(title, ...body) {
  $('card-title').textContent = title;
  $('card-body').replaceChildren(...body);
  if (!$('card').open) $('card').showModal();
}
const facts = (rows) => el('dl', {}, ...rows.flatMap(([k, v]) => [el('dt', { textContent: k }), el('dd', { textContent: v })]));
function showPerson(id) {
  const s = view.sessions.find((x) => x.id === id);
  if (!s) return;
  const input = el('input', { id: 'rename', value: s.renamed ? s.name : '', placeholder: s.name, maxLength: 40 });
  const form = el('form', { className: 'field' }, el('label', { htmlFor: 'rename', textContent: '改名字（留空就用資料夾名稱）' }), input, el('button', { textContent: '存起來' }));
  form.addEventListener('submit', (e) => { e.preventDefault(); post('/rename', { id, name: input.value }); $('card').close(); });
  const home = el('button', { type: 'button', className: 'home', textContent: '讓它回家' });
  home.title = '先從小屋收起來，對話不受影響。它再有動靜就會回來。';
  home.addEventListener('click', () => { post('/home', { id }); $('card').close(); });
  showCard(s.name, facts([['程式', APP[s.source]], ['狀態', doing(s)], ['資料夾', s.folder], ['用了多少 token', tokenText(s.tokens)], ['最後動靜', `${ago(Date.now() - s.lastAt)}前`]]), form, home);
}
function pinButton(m, after) {
  const b = el('button', { type: 'button', textContent: m.pinned ? '取消釘選' : '釘選' });
  b.addEventListener('click', async () => { await post('/pin', { name: m.name, on: !m.pinned }); after(); });
  return b;
}
function showModel(name) {
  const m = [...view.models.shown, ...view.models.dorm].find((x) => x.name === name);
  if (!m) return;
  showCard(m.name, facts([['狀態', modelDoing(m)], ['最後使用', m.lastUsedAt ? when(m.lastUsedAt) : '沒有紀錄'], ['佔用記憶體', m.memory ? size(m.memory) : '不知道']]), pinButton(m, () => $('card').close()));
}
const row = (name, small, action) => el('li', {}, el('span', { textContent: name }, el('small', { textContent: small })), action);
function showDorm() {
  openCard = showDorm;
  showCard('宿舍', el('ul', { className: 'rows' }, ...view.models.dorm.map((m) => row(m.name, modelDoing(m), pinButton(m, () => {})))));
}
function showMore() {
  openCard = showMore;
  showCard('其他人', el('ul', { className: 'rows' }, ...view.sessions.slice(MAX_PEOPLE).map((s) => {
    const b = el('button', { type: 'button', textContent: '看資料' });
    b.addEventListener('click', () => { openCard = null; showPerson(s.id); });
    return row(s.name, `${APP[s.source]}，${doing(s)}`, b);
  })));
}
// ---- a newer cabin ----
function showUpdate() {
  const u = view.update;
  if (!u) return $('card').close();
  openCard = showUpdate;
  if (u.state === 'working') return showCard('正在更新', el('p', { className: 'note', textContent: '會先試開新版，沒問題才換上去。好了以後小屋會自己重新打開，先不要關掉。' }));
  const go = el('button', { type: 'button', className: 'first', textContent: u.state === 'failed' ? '再試一次' : '現在更新' });
  go.addEventListener('click', () => post('/update', {}));
  const skip = el('button', { type: 'button', textContent: '略過這一版' });
  skip.addEventListener('click', () => { post('/skip', { version: u.version }); $('card').close(); toast('這一版不再提醒。改變主意的話，在右下角的小屋圖示按右鍵就能更新。'); });
  showCard('有新版可以更新',
    el('p', { className: 'note', textContent: `現在是 ${view.version}，新版是 ${u.version}。不更新也能照常使用。` }),
    ...(u.error ? [el('p', { className: 'problem', textContent: u.error })] : []),
    el('ul', { className: 'news' }, ...u.news.map((n) => el('li', { textContent: n }))),
    el('div', { className: 'choices' }, go, ...(view.desk === 'none' || u.skipped ? [] : [skip])));
}
$('update').addEventListener('click', showUpdate);
$('card').addEventListener('close', () => { if (!$('card').open) openCard = null; }); // it may already show the next card
$('dorm').addEventListener('click', showDorm);
$('more').addEventListener('click', showMore);

// ---- buttons ----
function drawTools() {
  $('update').hidden = !view?.update || (view.update.skipped && view.desk !== 'none'); // without the tray icon this is the only way
  $('mute').setAttribute('aria-pressed', String(muted));
  $('mute').textContent = muted ? '已靜音' : '靜音';
  $('desk').hidden = !view || view.desk === 'none';
  $('desk').setAttribute('aria-pressed', String(view?.desk === 'on'));
  $('allow').hidden = !('Notification' in window) || Notification.permission !== 'default';
}
$('mute').addEventListener('click', () => { muted = !muted; post('/mute', { on: muted }); drawTools(); if (!muted) ring(); });
$('desk').addEventListener('click', () => post('/desk', { on: view.desk !== 'on' }));
$('allow').addEventListener('click', async () => { await Notification.requestPermission(); drawTools(); });
drawTools();

// ---- live updates ----
let downTimer = null;
const stream = new EventSource(`/stream?w=${me}`);
const tellVisible = () => post('/visible', { w: me, on: document.visibilityState === 'visible' });
addEventListener('visibilitychange', tellVisible);
if (localStorage.getItem('muted') === '1') post('/mute', { on: true }); // older versions kept this here
localStorage.removeItem('muted');
stream.onopen = () => { tellVisible(); clearTimeout(downTimer); downTimer = null; $('disconnected').hidden = true; };
stream.onerror = () => { downTimer ??= setTimeout(() => { $('disconnected').hidden = false; }, view?.update?.state === 'working' ? 60_000 : 8000); };
stream.onmessage = (e) => {
  const first = !view, boot = view?.boot;
  view = JSON.parse(e.data);
  if (boot && boot !== view.boot) { location.reload(); return; } // the cabin was restarted, maybe with a newer page
  muted = view.muted;
  render();
  drawTools();
  remind(first);
  if (first) {
    const was = sessionStorage.getItem('version');
    if (view.version) sessionStorage.setItem('version', view.version);
    if (was && view.version && was !== view.version) toast(`已經更新到 ${view.version}`);
    if (location.hash === '#update') { history.replaceState(null, '', '/'); if (view.update) showUpdate(); }
  }
  if (openCard && $('card').open) openCard();
};
setInterval(() => { if (view) { render(); remind(false); } }, 5000);

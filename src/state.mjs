// Turns hook events into character states. No I/O here, so every rule can be tested.

const MIN = 60_000;
export const LOST_AFTER = 10 * MIN;
export const HOME_AFTER = 24 * 60 * MIN;
const JITTER = 2000; // background notifications can arrive slightly out of order
const NAME_MAX = 40;
const DAYS_KEPT = 60;

const WORK = new Set(['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionDenied']);
const TOOL_ENDED = new Set(['PostToolUse', 'PostToolUseFailure', 'PermissionDenied']);
const TURN_ENDED = { Stop: 'done', StopFailure: 'error', Interrupt: 'idle' };
const ASKING_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);
const ASKING_NOTES = new Set(['permission_prompt', 'elicitation_dialog', 'elicitation_url_dialog', 'agent_needs_input']);
const KNOWN = new Set([...WORK, ...Object.keys(TURN_ENDED), 'PermissionRequest', 'Notification', 'SessionStart', 'SessionEnd']);
const ORDER = { waiting: 0, error: 1, done: 2, working: 3, lost: 4, idle: 5 };
const BUSY = new Set(['working', 'lost']); // keep these in place: their lastAt changes every few seconds
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const str = (v, max = 1000) => (typeof v === 'string' ? v.slice(0, max) : '');

function dayOf(t) {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function folderName(cwd) {
  const parts = cwd.split(/[\\/]+/).filter(Boolean);
  return parts.at(-1) || '未命名';
}

function linkFor(s) {
  if (s.source === 'codex') return UUID.test(s.session) ? `codex://threads/${s.session}` : null;
  if (s.entry === 'claude-desktop') {
    const ok = s.host.startsWith('local_') && UUID.test(s.host.slice(6));
    return ok ? `claude://code/continue?session=${s.host}` : 'claude://code/main-window';
  }
  if (s.entry === 'claude-vscode') {
    const path = s.cwd.split(/[\\/]+/).filter(Boolean).map((p) => (/^[A-Za-z]:$/.test(p) ? p : encodeURIComponent(p)));
    return path.length ? `vscode://file/${path.join('/')}` : null;
  }
  return null; // a terminal window has no link
}

export function createState({ saved } = {}) {
  const sessions = new Map();
  const names = new Map();
  const asked = new Map(); // day -> how often you were asked. Numbers only, and only while the cabin is open.

  if (Array.isArray(saved?.names)) {
    for (const pair of saved.names) if (Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'string') names.set(pair[0], pair[1]);
  }
  if (Array.isArray(saved?.sessions)) {
    for (const s of saved.sessions) {
      if (!s || typeof s.id !== 'string' || typeof s.session !== 'string' || typeof s.cwd !== 'string' || !Number.isFinite(s.lastAt) || !(s.status in ORDER)) continue;
      const missed = s.status === 'working' || s.status === 'waiting'; // we were closed, so we cannot know
      sessions.set(s.id, { ...s, status: missed ? 'lost' : s.status, waiting: null });
    }
  }

  if (Array.isArray(saved?.asked)) {
    const count = (n) => (Number.isInteger(n) && n >= 0 ? n : 0);
    const pair = (c) => ({ approval: count(c?.approval), question: count(c?.question) });
    for (const d of saved.asked) if (/^\d{4}-\d\d-\d\d$/.test(d?.day)) asked.set(d.day, { day: d.day, claude: pair(d.claude), codex: pair(d.codex) });
  }

  function countsFor(t) {
    const day = dayOf(t);
    if (!asked.has(day)) asked.set(day, { day, claude: { approval: 0, question: 0 }, codex: { approval: 0, question: 0 } });
    return asked.get(day);
  }

  function nextNumber(cwd) {
    const used = new Set([...sessions.values()].filter((s) => s.cwd === cwd).map((s) => s.no));
    let n = 1;
    while (used.has(n)) n++;
    return n;
  }

  function goHome(now) {
    for (const [id, s] of sessions) if (now - s.lastAt > HOME_AFTER) sessions.delete(id);
  }

  // The apps end every chat when they update, close or the computer shuts down. The chat itself is still there, so its character stays and rests.
  function ended(id, at) {
    const s = sessions.get(id);
    if (!s) return false;
    if (s.source !== 'codex' && s.entry !== 'claude-desktop') return sessions.delete(id); // you closed that window
    if (at < s.lastAt) return false; // already going again
    if (s.status !== 'done' && s.status !== 'error') Object.assign(s, { status: 'idle', tool: '' });
    s.waiting = null;
    s.acked = false;
    return true; // lastAt stays, so it still goes home a day after you last used it
  }

  function clearsWaiting(s, e, agent) {
    const w = s.waiting;
    if (!w) return false;
    if (!agent && (e.event === 'UserPromptSubmit' || e.event in TURN_ENDED)) return true;
    if (w.agent !== agent) return false;
    if (TOOL_ENDED.has(e.event)) return !w.tool || w.tool === str(e.tool, 200);
    return e.event === 'PreToolUse' && e.at - w.since > JITTER; // it moved on to another step
  }

  function apply(e) {
    if (!e || typeof e !== 'object' || !KNOWN.has(e.event) || !Number.isFinite(e.at)) return false;
    if (e.source !== 'claude' && e.source !== 'codex') return false;
    const session = str(e.session, 200);
    if (!session) return false;
    const id = `${e.source}:${session}`;
    if (e.event === 'SessionEnd') return ended(id, e.at);
    goHome(e.at);

    let s = sessions.get(id);
    if (!s) {
      if (e.event === 'SessionStart' || e.event === 'Notification') return false; // appears with its first real activity
      if (e.source === 'codex' && !str(e.transcript)) return false; // Codex's own short-lived helper chats keep no record
      const cwd = str(e.cwd);
      const host = str(e.host);
      if (host) for (const [other, o] of sessions) if (o.source === e.source && o.host === host) sessions.delete(other); // the same chat, cleared and started over
      s = { id, source: e.source, session, cwd, host: '', entry: '', transcript: '', no: nextNumber(cwd), status: 'idle', waiting: null, acked: false, firstAt: e.at, lastAt: e.at, tool: '' };
      sessions.set(id, s);
    }
    for (const k of ['host', 'entry', 'transcript']) if (str(e[k])) s[k] = str(e[k]);

    const agent = str(e.agent, 200);
    const tool = str(e.tool, 200);
    const auto = e.event === 'PermissionRequest' && e.auto === true; // Codex's own reviewer answers this one, not you
    const asks = (e.event === 'PermissionRequest' && !auto)
      || (e.event === 'PreToolUse' && ASKING_TOOLS.has(tool))
      || (e.event === 'Notification' && ASKING_NOTES.has(e.kind));

    if (e.at < s.lastAt - (asks ? JITTER : 0)) return false; // an old notification arrived late
    s.lastAt = Math.max(s.lastAt, e.at);
    const counts = countsFor(e.at)[e.source];

    if (asks) {
      if (e.event === 'Notification' && s.waiting) return true; // the same request, reported a second time
      const w = s.waiting;
      const repeat = w && w.tool === tool && w.agent === agent && Math.abs(e.at - w.since) <= JITTER;
      const question = ASKING_TOOLS.has(tool) || (e.event === 'Notification' && e.kind !== 'permission_prompt');
      if (!repeat) counts[question ? 'question' : 'approval']++;
      s.waiting = { since: e.at, tool, agent, back: s.waiting?.back ?? (s.status === 'lost' ? 'working' : s.status) };
      s.status = 'waiting';
      s.acked = false;
      return true;
    }
    if (s.status === 'waiting') {
      if (!clearsWaiting(s, e, agent)) return true;
      s.status = agent ? s.waiting.back : 'working';
      s.waiting = null;
      s.acked = false;
    }
    if (agent) return true; // helpers never change what the main character is doing
    if (WORK.has(e.event) || auto) { s.status = 'working'; s.tool = tool; }
    else if (e.event in TURN_ENDED) { s.status = TURN_ENDED[e.event]; s.tool = ''; }
    return true;
  }

  function snapshot(now) {
    goHome(now);
    const all = [...sessions.values()];
    const list = all.map((s) => {
      const siblings = all.filter((o) => o.cwd === s.cwd).length;
      const custom = names.get(s.id);
      const status = s.status === 'working' && now - s.lastAt > LOST_AFTER ? 'lost' : s.status;
      return {
        id: s.id, source: s.source, session: s.session, status,
        name: custom || (siblings > 1 ? `${folderName(s.cwd)} ${s.no}` : folderName(s.cwd)),
        renamed: Boolean(custom), folder: folderName(s.cwd), entry: s.entry, tool: s.tool,
        waitingSince: s.waiting?.since ?? null, waitingTool: s.waiting?.tool ?? null, waitingFor: s.waiting ? (ASKING_TOOLS.has(s.waiting.tool) ? 'question' : 'approval') : null,
        acked: s.acked, firstAt: s.firstAt, lastAt: s.lastAt, transcript: s.transcript, link: linkFor(s),
      };
    });
    list.sort((a, b) => ORDER[a.status] - ORDER[b.status]
      || (a.status === 'waiting' ? a.waitingSince - b.waitingSince : BUSY.has(a.status) ? a.firstAt - b.firstAt : b.lastAt - a.lastAt)
      || a.id.localeCompare(b.id));
    return { sessions: list };
  }

  return {
    apply,
    asked: () => [...asked.values()].sort((a, b) => a.day.localeCompare(b.day)).slice(-DAYS_KEPT),
    snapshot,
    markSeen(id) {
      const s = sessions.get(id);
      if (!s) return false;
      if (s.status === 'waiting') s.acked = true;
      else if (s.status === 'done' || s.status === 'error') s.status = 'idle';
      return true;
    },
    sendHome: (id) => sessions.delete(id), // comes back by itself with its next activity
    rename(id, name) {
      if (!sessions.has(id)) return false;
      const clean = str(name).replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
      if (clean) names.set(id, clean); else names.delete(id);
      return true;
    },
    save() { return { sessions: [...sessions.values()], names: [...names].slice(-500), asked: this.asked() }; },
  };
}

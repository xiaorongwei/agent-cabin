// Decides who is out on the desktop, and what they say. No I/O here, so every rule can be tested.
// While you look at the cabin window, only those with something to tell you come out. Otherwise everyone is out as a pet.

export const SETTLE = 2500; // some agents stop for a moment and then carry on
export const DONE_STAYS = 15_000; // how long "done" is said out loud
const REMIND_AFTER = 5 * 60_000;
const MAX_CALLING = 4;
const MAX_PETS = 6;
const APP = { claude: 'Claude', codex: 'Codex' };
const LABEL = { working: '工作中', idle: '閒著', lost: '沒消息', done: '做完了', error: '出錯了', seen: '還在等你', ask: '在等你' };
const RANK = { ask: 0, error: 1, seen: 3, working: 3, done: 4, lost: 5, idle: 6 };

const JOBS = [
  [/^(Bash|PowerShell|Monitor|shell|exec_command)$/i, '執行指令'],
  [/^(Edit|Write|MultiEdit|NotebookEdit|apply_patch)$/, '修改檔案'],
  [/^(WebFetch|WebSearch)$/, '上網查資料'],
  [/^mcp__/, '使用外部工具'],
];

function asks(s) {
  if (s.waitingTool === 'ExitPlanMode') return '計畫寫好了，請你看過再決定。';
  if (s.waitingFor === 'question') return '我有問題想問你，請你選一個答案。';
  if (!s.waitingTool) return '我需要你處理一件事，請你過來看看。';
  return `我想${JOBS.find(([name]) => name.test(s.waitingTool))?.[1] ?? '做下一步'}，請你同意或拒絕。`;
}

export function createDesk() {
  let before = null; // id -> { status, since }

  return {
    view(sessions, now, { indoors = true } = {}) {
      const first = !before;
      const seen = new Map();
      const out = [];
      for (const s of sessions) {
        const old = before?.get(s.id);
        const since = old?.status === s.status ? old.since : first ? -Infinity : now; // already so when the cabin opened: old news
        seen.set(s.id, { status: s.status, since });
        const waited = now - since;
        const pose = s.status === 'waiting' ? (s.acked ? 'seen' : 'ask') : s.status;
        let text = null, calls = 0;
        if (pose === 'ask') { text = asks(s); calls = now - s.waitingSince >= REMIND_AFTER ? 2 : 1; }
        else if (pose === 'error' && waited >= SETTLE && waited < Infinity) text = '我出錯停下來了，請你來看看。';
        else if (pose === 'done' && waited >= SETTLE && waited < SETTLE + DONE_STAYS) text = '我做完了！';
        if (text || !indoors) out.push({ id: s.id, source: s.source, name: s.name, pose, text, calls, label: `${APP[s.source]}，${LABEL[pose]}`, link: s.link });
      }
      before = seen;
      const rank = (p) => (p.text && p.pose === 'done' ? 2 : RANK[p.pose]);
      return out.sort((a, b) => rank(a) - rank(b)).slice(0, indoors ? MAX_CALLING : MAX_PETS);
    },
  };
}

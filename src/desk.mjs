// Decides who walks out onto the desktop, and what they say. No I/O here, so every rule can be tested.

export const SETTLE = 2500; // some agents stop for a moment and then carry on
export const DONE_STAYS = 15_000;
const MAX = 4;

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
    view(sessions, now) {
      const first = !before;
      const seen = new Map();
      const out = [];
      for (const s of sessions) {
        const old = before?.get(s.id);
        const since = old?.status === s.status ? old.since : first ? -Infinity : now; // already so when the cabin opened: old news
        seen.set(s.id, { status: s.status, since });
        const waited = now - since;
        const show = (pose, text) => out.push({ id: s.id, source: s.source, name: s.name, pose, text, link: s.link });
        if (s.status === 'waiting' && !s.acked) show('ask', asks(s));
        else if (s.status === 'error' && waited >= SETTLE && waited < Infinity) show('error', '我出錯停下來了，請你來看看。');
        else if (s.status === 'done' && waited >= SETTLE && waited < SETTLE + DONE_STAYS) show('done', '我做完了！');
      }
      before = seen;
      const rank = { ask: 0, error: 1, done: 2 };
      return out.sort((a, b) => rank[a.pose] - rank[b.pose]).slice(0, MAX);
    },
  };
}

// Wording shared by the cabin window and the desktop pets.
export const APP = { claude: 'Claude', codex: 'Codex' };
export const LOW = 10; // percent left

export function ago(ms) {
  const m = Math.floor(ms / 60_000);
  if (m < 1) return '不到 1 分鐘';
  if (m < 60) return `${m} 分鐘`;
  return m < 1440 ? `${Math.floor(m / 60)} 小時` : `${Math.floor(m / 1440)} 天`;
}
export function when(t) {
  const d = new Date(t), now = new Date();
  const days = Math.round((new Date(d).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86_400_000);
  const day = days === 0 ? '今天' : days === 1 ? '明天' : `${d.getMonth() + 1}/${d.getDate()}`;
  return `${day} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
export const tokenText = (n) => (n == null ? '不知道' : n >= 1e8 ? `${(n / 1e8).toFixed(1)} 億` : n >= 1e4 ? `${(n / 1e4).toFixed(n >= 1e6 ? 0 : 1)} 萬` : String(n));

/** One line per app, such as "Claude 剩餘量：5 小時 23%，每週 83%". */
export function quotaLine(who, u, now, long = false) {
  if (!u?.windows?.length) return `${APP[who]} 剩餘量：不知道`;
  const parts = u.windows.map((w) => `${w.label} ${w.state === 'reset' ? '已重置' : `${w.left}%${long ? `（${when(w.resetsAt)} 重置）` : ''}`}`);
  const age = now - u.at;
  return `${APP[who]} 剩餘量：${parts.join('，')}${long && age >= 10 * 60_000 ? `，${ago(age)}前的資料` : ''}`;
}
export const lowQuota = (who, w) => ({ name: `${APP[who]} 快用完了`, text: `${w.label}額度剩 ${w.left}%，${when(w.resetsAt)} 重置` });

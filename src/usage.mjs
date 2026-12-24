// Reads usage numbers from the record files Claude Code and Codex keep on this computer.
// Those files also hold conversations: only the numbers below are taken out of them.
import { open, readdir, stat } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

const CHUNK = 1 << 20;
const TAIL = 512 * 1024;
const num = (v) => (Number.isFinite(v) ? v : 0);

function label(minutes) {
  if (minutes === 10080) return '每週';
  if (minutes % 1440 === 0) return `${minutes / 1440} 天`;
  return `${Math.round(minutes / 60)} 小時`;
}

export function makeWindow(minutes, used, resetsAtSec) {
  if (!Number.isFinite(minutes) || !Number.isFinite(used) || !Number.isFinite(resetsAtSec)) return null;
  return { minutes, used: Math.min(100, Math.max(0, used)), resetsAt: resetsAtSec * 1000 };
}

export function normalizeClaudeLimits(r, at) {
  const windows = [[300, r?.five_hour], [10080, r?.seven_day]].map(([m, w]) => makeWindow(m, w?.used_percentage, w?.resets_at)).filter(Boolean);
  return windows.length ? { at, plan: null, windows } : null;
}

export function viewLimits(limits, now) {
  if (!limits) return null;
  return {
    at: limits.at, plan: limits.plan ?? null,
    windows: limits.windows.map((w) => {
      const reset = w.resetsAt <= now;
      const used = Math.round(w.used);
      return { label: label(w.minutes), state: reset ? 'reset' : 'ok', used: reset ? null : used, left: reset ? null : 100 - used, resetsAt: w.resetsAt };
    }),
  };
}

function parseCodexLine(line) {
  if (!line.includes('"token_count"')) return null;
  try {
    const o = JSON.parse(line);
    return o?.payload?.type === 'token_count' ? { at: Date.parse(o.timestamp), ...o.payload } : null;
  } catch { return null; }
}

async function readRange(file, start, end) {
  const fh = await open(file, 'r');
  try {
    const buf = Buffer.alloc(end - start);
    const { bytesRead } = await fh.read(buf, 0, buf.length, start);
    return buf.subarray(0, bytesRead);
  } finally { await fh.close(); }
}

function parseReviewer(line) {
  if (!line.includes('"approvals_reviewer"')) return null;
  try {
    const o = JSON.parse(line);
    const who = o?.type === 'turn_context' ? o.payload?.approvals_reviewer
      : o?.payload?.type === 'thread_settings_applied' ? o.payload.thread_settings?.approvals_reviewer : null;
    return typeof who === 'string' ? who : null;
  } catch { return null; }
}

export function createUsage({ home }) {
  const codexDir = resolve(home, '.codex', 'sessions');
  const allowed = [codexDir, resolve(home, '.claude', 'projects')];
  const files = new Map(); // path -> { offset, rest, perMessage, total }

  async function listJsonl(dir, recursive) {
    try {
      const names = await readdir(dir, { recursive });
      return names.filter((n) => n.endsWith('.jsonl')).map((n) => join(dir, n));
    } catch { return []; }
  }

  async function codexLimits() {
    const found = [];
    for (const f of await listJsonl(codexDir, true)) {
      try { found.push({ f, size: (await stat(f)).size, mtime: (await stat(f)).mtimeMs }); } catch { /* removed meanwhile */ }
    }
    found.sort((a, b) => b.mtime - a.mtime);
    let best = null;
    for (const { f, size } of found.slice(0, 6)) {
      let text;
      try { text = (await readRange(f, Math.max(0, size - TAIL), size)).toString('utf8'); } catch { continue; }
      for (const line of text.split('\n').reverse()) {
        const r = parseCodexLine(line);
        if (!r?.rate_limits || !Number.isFinite(r.at)) continue;
        const windows = [r.rate_limits.primary, r.rate_limits.secondary].map((w) => makeWindow(w?.window_minutes, w?.used_percent, w?.resets_at)).filter(Boolean);
        if (!windows.length) continue;
        if (!best || r.at > best.at) best = { at: r.at, plan: typeof r.rate_limits.plan_type === 'string' ? r.rate_limits.plan_type : null, windows };
        break;
      }
    }
    return best;
  }

  function isAllowed(path) {
    if (typeof path !== 'string' || !path.endsWith('.jsonl')) return false;
    const full = resolve(path);
    return allowed.some((dir) => full.toLowerCase().startsWith((dir + sep).toLowerCase()));
  }

  // Who answers approvals in this Codex conversation: 'user', 'auto_review', or null when we cannot tell.
  // The newest setting counts, so read from the end.
  async function codexReviewer(file) {
    if (!isAllowed(file)) return null;
    try {
      let end = (await stat(file)).size, tail = Buffer.alloc(0);
      while (end > 0) {
        const start = Math.max(0, end - CHUNK);
        const buf = Buffer.concat([await readRange(file, start, end), tail]);
        const cut = start > 0 ? buf.indexOf(10) : -1; // the first line may have begun earlier
        end = start;
        if (start > 0 && cut < 0) { tail = buf; continue; }
        for (const line of buf.subarray(cut + 1).toString('utf8').split('\n').reverse()) {
          const who = parseReviewer(line);
          if (who) return who;
        }
        tail = buf.subarray(0, cut + 1);
      }
    } catch { /* not written yet */ }
    return null;
  }

  // Reads only what was added since last time; a half-written last line waits for the next call.
  // The saved part of a conversation is read again for every answer. Counting that would make the total many times too big.
  async function scan(file, source) {
    const size = (await stat(file)).size;
    let c = files.get(file);
    if (!c || size < c.offset) { c = { offset: 0, rest: Buffer.alloc(0), perMessage: new Map(), total: 0 }; files.set(file, c); }
    while (c.offset < size) {
      const buf = Buffer.concat([c.rest, await readRange(file, c.offset, Math.min(size, c.offset + CHUNK))]);
      const read = buf.length - c.rest.length;
      if (!read) break;
      c.offset += read;
      const cut = buf.lastIndexOf(10);
      c.rest = Buffer.from(buf.subarray(cut + 1));
      if (cut < 0) continue;
      for (const line of buf.subarray(0, cut).toString('utf8').split('\n')) {
        if (source === 'codex') {
          const u = parseCodexLine(line)?.info?.total_token_usage;
          if (Number.isFinite(u?.total_tokens)) c.total = Math.max(0, u.total_tokens - num(u.cached_input_tokens));
        } else if (line.includes('"usage"')) {
          let m;
          try { m = JSON.parse(line)?.message; } catch { continue; }
          const u = m?.usage;
          if (!u || typeof u !== 'object' || typeof m.id !== 'string') continue;
          const n = num(u.input_tokens) + num(u.cache_creation_input_tokens) + num(u.output_tokens);
          c.total += n - (c.perMessage.get(m.id) ?? 0);
          c.perMessage.set(m.id, n);
        }
      }
    }
    return c.total;
  }

  async function sessionTokens(s) {
    if (!isAllowed(s.transcript)) return null;
    const list = [resolve(s.transcript)];
    if (s.source === 'claude') list.push(...await listJsonl(join(list[0].slice(0, -'.jsonl'.length), 'subagents'), false));
    let sum = null;
    for (const f of list) {
      try { sum = (sum ?? 0) + await scan(f, s.source); } catch { /* not written yet */ }
    }
    return sum;
  }

  return { codexLimits, codexReviewer, sessionTokens };
}

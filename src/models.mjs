// Asks Ollama and llama.cpp (directly or through NVIDIA PAIR) which models exist and which are loaded.
// PAIR does not pass on what its other machines have loaded, so its history file fills in "just finished".
import { readFile, stat } from 'node:fs/promises';

const JUST_DONE = 60_000;
const RECENT = 24 * 3600_000;
const TAGS_EVERY = 30_000;
const MAX_RECENT = 6;
const RANK = { awake: 0, justDone: 1, asleep: 2 };

export function createModels({ ollama = 'http://127.0.0.1:11434', llamacpp = 'http://127.0.0.1:8080', historyFile, fetch = globalThis.fetch }) {
  let tags = null, tagsAt = -Infinity, loaded = null, cpp = null;
  let history = new Map(), historyMtime = 0, viaRouter = false, polled = false;

  async function get(url) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(2500) });
      return r.ok ? await r.json() : null;
    } catch { return null; }
  }

  async function readHistory() {
    if (!historyFile) return;
    try {
      const { mtimeMs } = await stat(historyFile);
      viaRouter = true;
      if (mtimeMs === historyMtime) return;
      const rows = JSON.parse(await readFile(historyFile, 'utf8'));
      const next = new Map();
      for (const w of Array.isArray(rows) ? rows : []) {
        if (typeof w?.model !== 'string' || !Number.isFinite(w.completedAt)) continue;
        if ((next.get(w.model)?.at ?? 0) < w.completedAt) next.set(w.model, { at: w.completedAt, took: Number.isFinite(w.createdAt) ? w.completedAt - w.createdAt : null });
      }
      history = next;
      historyMtime = mtimeMs;
    } catch (e) {
      if (e.code === 'ENOENT') { viaRouter = false; history = new Map(); historyMtime = 0; }
      // otherwise it was caught mid-write: keep the last good copy and read again next time
    }
  }

  async function poll(now) {
    const wantTags = !tags || now - tagsAt >= TAGS_EVERY;
    const [t, ps, c] = await Promise.all([wantTags ? get(`${ollama}/api/tags`) : null, get(`${ollama}/api/ps`), get(`${llamacpp}/v1/models`), readHistory()]);
    if (Array.isArray(t?.models)) { tags = t.models.map((m) => m?.name).filter((n) => typeof n === 'string'); tagsAt = now; }
    loaded = Array.isArray(ps?.models) ? new Map(ps.models.filter((m) => typeof m?.name === 'string').map((m) => [m.name, Number.isFinite(m.size_vram) ? m.size_vram : null])) : null;
    cpp = Array.isArray(c?.data) ? c.data.filter((m) => typeof m?.id === 'string' && m.status) : null;
    polled = true;
  }

  function view(now, pinned) {
    if (!polled) return { status: 'loading', viaRouter, shown: [], dorm: [] };
    const all = new Map();
    const add = (name, awake, memory = null) => {
      const h = history.get(name);
      const status = awake ? 'awake' : h && now - h.at < JUST_DONE ? 'justDone' : 'asleep';
      all.set(name, { name, status, memory, lastUsedAt: h?.at ?? null, tookMs: h?.took ?? null, pinned: pinned.includes(name) });
    };
    for (const [name, h] of history) if (now - h.at < RECENT) add(name, false);
    for (const name of tags ?? []) add(name, false);
    for (const m of cpp ?? []) add(m.id, m.status.value === 'loaded');
    for (const [name, memory] of loaded ?? []) add(name, true, memory);
    for (const name of pinned) if (!all.has(name)) add(name, false);

    const list = [...all.values()].sort((a, b) => RANK[a.status] - RANK[b.status] || (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0) || a.name.localeCompare(b.name));
    let recent = 0;
    const isShown = (m) => m.status !== 'asleep' || m.pinned || (m.lastUsedAt && now - m.lastUsedAt < RECENT && ++recent <= MAX_RECENT);
    const shown = list.filter(isShown);
    return {
      status: loaded ? 'ok' : cpp ? 'partial' : 'offline',
      viaRouter, shown, dorm: list.filter((m) => !shown.includes(m)),
    };
  }

  return { poll, view };
}

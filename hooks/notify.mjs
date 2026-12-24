// Tells the cabin that something happened. Installed to ~/.agent-cabin/ by src/setup.mjs.
// Sends only the fields below: never your messages, tool contents or replies.
// Whatever goes wrong, it ends quietly, so Claude Code and Codex are never affected.
const at = Date.now();
const source = process.argv[2];
const port = Number(process.env.AGENT_CABIN_PORT) || 4777;
const quit = () => process.exit(0);
process.on('uncaughtException', quit);
process.on('unhandledRejection', quit);
setTimeout(quit, 2500).unref();

const parts = [];
for await (const part of process.stdin) parts.push(part);
const j = JSON.parse(Buffer.concat(parts).toString('utf8'));
const claude = source === 'claude';

await fetch(`http://127.0.0.1:${port}/event`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-agent-cabin': '1' },
  body: JSON.stringify({
    source, at,
    event: j.hook_event_name,
    session: j.session_id,
    cwd: j.cwd,
    tool: j.tool_name,
    agent: j.agent_id,
    kind: j.notification_type,
    transcript: j.transcript_path,
    entry: claude ? process.env.CLAUDE_CODE_ENTRYPOINT : undefined,
    host: claude ? process.env.CLAUDE_CODE_HOST_SESSION_ID : undefined,
  }),
  signal: AbortSignal.timeout(800),
}).catch(() => {});
quit();

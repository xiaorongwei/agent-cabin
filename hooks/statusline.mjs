// Status line for Claude Code in a terminal: shows what is left of the plan and passes it to the cabin.
// Installed to ~/.agent-cabin/ by src/setup.mjs. Sends only the plan percentages.
const port = Number(process.env.AGENT_CABIN_PORT) || 4777;
const quit = () => process.exit(0);
process.on('uncaughtException', quit);
process.on('unhandledRejection', quit);
setTimeout(quit, 2500).unref();

const parts = [];
for await (const part of process.stdin) parts.push(part);
const limits = JSON.parse(Buffer.concat(parts).toString('utf8')).rate_limits;
const left = (w) => (Number.isFinite(w?.used_percentage) ? `${Math.max(0, 100 - Math.round(w.used_percentage))}%` : null);
const text = [['5 小時剩', left(limits?.five_hour)], ['每週剩', left(limits?.seven_day)]].filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join(' · ');
if (text) {
  process.stdout.write(`${text}\n`);
  await fetch(`http://127.0.0.1:${port}/limits`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-agent-cabin': '1' },
    body: JSON.stringify({ rate_limits: { five_hour: limits.five_hour, seven_day: limits.seven_day } }),
    signal: AbortSignal.timeout(800),
  }).catch(() => {});
}
process.exitCode = 0;

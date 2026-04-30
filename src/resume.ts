import { spawn } from "node:child_process";

export interface ResumeOptions {
  bin: string;
  cwd: string;
  sessionId: string;
  text: string;
}

// Append `text` as the next user turn to a Claude Code session.
// Fire-and-forget — the resumed run's Stop hook will post results back to
// Slack via the notify endpoint.
export function resumeSession(opts: ResumeOptions): void {
  const args = [
    "-p",
    "--resume",
    opts.sessionId,
    "--dangerously-skip-permissions",
    opts.text,
  ];
  const child = spawn(opts.bin, args, {
    cwd: opts.cwd,
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  const tag = `[resume sid=${opts.sessionId.slice(0, 8)}]`;
  child.stdout?.on("data", (d) => process.stdout.write(`${tag} ${d}`));
  child.stderr?.on("data", (d) => process.stderr.write(`${tag}! ${d}`));
  child.on("error", (e) => console.error(`${tag} spawn error:`, e));
  child.on("exit", (code) =>
    console.log(`${tag} exit code=${code}`),
  );
  child.unref();
}

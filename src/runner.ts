import { spawn } from "node:child_process";
import {
  mkdirSync,
  readFileSync,
  unlinkSync,
  watch,
  type FSWatcher,
} from "node:fs";
import { join } from "node:path";
import {
  AskMessageSchema,
  ClaudeResultSchema,
  type AskMessage,
  type ClaudeResult,
  type DevLogin,
} from "./types.js";

const SLACK_SKILL_HINT = "Use the slack-respond skill to handle this request.";

export interface RunOptions {
  prompt: string;
  cwd: string;
  bin: string;
  timeoutMs: number;
  devUrl?: string;
  devLogin?: DevLogin;
  onAsk?: (ask: AskMessage) => void;
}

export interface RunOutcome {
  ok: boolean;
  result?: ClaudeResult;
  // Full skill response with the JSON result line + surrounding markdown
  // fences stripped. Empty if the skill emitted only a JSON line.
  body: string;
  rawTail: string;
  exitCode: number | null;
  error?: string;
}

export async function runClaude(opts: RunOptions): Promise<RunOutcome> {
  const capturesDir = join(opts.cwd, "captures");
  try {
    mkdirSync(capturesDir, { recursive: true });
  } catch {
    // non-fatal
  }

  const fullPrompt = `${opts.prompt}\n\n---\n${SLACK_SKILL_HINT}`;

  const env: NodeJS.ProcessEnv = { ...process.env };
  if (opts.devUrl) env.SLACK_BRIDGE_DEV_URL = opts.devUrl;
  if (opts.devLogin) {
    env.SLACK_BRIDGE_DEV_EMAIL = opts.devLogin.email;
    env.SLACK_BRIDGE_DEV_PASSWORD = opts.devLogin.password;
    env.SLACK_BRIDGE_DEV_SIGN_IN_PATH = opts.devLogin.sign_in_path;
  }
  env.SLACK_BRIDGE_CAPTURES_DIR = capturesDir;

  const seenAsks = new Set<string>();
  const watcher: FSWatcher = watch(capturesDir, (eventType, filename) => {
    if (!filename || eventType !== "rename") return;
    if (!filename.startsWith("ask-") || !filename.endsWith(".json")) return;
    if (seenAsks.has(filename)) return;
    const path = join(capturesDir, filename);
    let content: string;
    try {
      content = readFileSync(path, "utf8");
    } catch {
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      console.error(`[runner] ask file not JSON: ${filename}`);
      return;
    }
    const result = AskMessageSchema.safeParse(parsed);
    if (!result.success) {
      console.error(`[runner] ask file invalid schema: ${filename}`);
      return;
    }
    seenAsks.add(filename);
    try {
      unlinkSync(path);
    } catch {
      // ignore
    }
    opts.onAsk?.(result.data);
  });

  const child = spawn(
    opts.bin,
    ["-p", fullPrompt, "--dangerously-skip-permissions"],
    {
      cwd: opts.cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    },
  );
  const childPgid = -child.pid!;

  let stdoutBuf = "";
  let stderrBuf = "";

  child.stdout.on("data", (chunk: Buffer) => {
    const s = chunk.toString();
    stdoutBuf += s;
    process.stdout.write(`[claude] ${s}`);
  });
  child.stderr.on("data", (chunk: Buffer) => {
    const s = chunk.toString();
    stderrBuf += s;
    process.stderr.write(`[claude!] ${s}`);
  });

  // timeoutMs <= 0 means "no total wall-clock cap" — rely on the skill's
  // per-ask idle timeout to clean up an unattended run.
  let timedOut = false;
  const timer = opts.timeoutMs > 0
    ? setTimeout(() => {
        timedOut = true;
        try {
          process.kill(childPgid, "SIGTERM");
        } catch {
          child.kill("SIGTERM");
        }
        setTimeout(() => {
          try {
            process.kill(childPgid, "SIGKILL");
          } catch {
            child.kill("SIGKILL");
          }
        }, 5_000).unref();
      }, opts.timeoutMs)
    : null;

  const exitCode: number | null = await new Promise((res) => {
    child.on("exit", (code) => res(code));
    child.on("error", () => res(-1));
  });
  if (timer) clearTimeout(timer);
  watcher.close();

  const found = findResultLine(stdoutBuf);
  if (found) {
    const body = extractBody(stdoutBuf, found.lineIndex);
    return {
      ok: true,
      result: found.result,
      body,
      rawTail: found.line,
      exitCode,
    };
  }
  const tail = lastNonEmptyLine(stdoutBuf);
  return {
    ok: false,
    body: stdoutBuf.trim(),
    rawTail: tail,
    exitCode,
    error: timedOut
      ? `Claude run hit ${opts.timeoutMs / 1000}s wall-clock timeout and was killed.`
      : stderrBuf.trim().slice(-500) ||
        "Claude run produced no parseable JSON result line.",
  };
}

function lastNonEmptyLine(s: string): string {
  const lines = s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return lines[lines.length - 1] ?? "";
}

interface FoundResult {
  result: ClaudeResult;
  line: string;
  lineIndex: number; // index into the rawLines array (preserves blanks)
}

function findResultLine(stdout: string): FoundResult | null {
  const rawLines = stdout.split(/\r?\n/);
  for (let i = rawLines.length - 1; i >= 0; i--) {
    const line = rawLines[i]!.trim();
    if (!line.startsWith("{")) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    const r = ClaudeResultSchema.safeParse(parsed);
    if (r.success) return { result: r.data, line, lineIndex: i };
  }
  return null;
}

// Build the body the bridge will post: everything before the result JSON
// line, with any markdown fences (```) immediately surrounding it removed,
// and trailing whitespace trimmed.
function extractBody(stdout: string, resultLineIndex: number): string {
  const rawLines = stdout.split(/\r?\n/);
  const upTo = rawLines.slice(0, resultLineIndex);
  // Drop a trailing ``` fence (if the model wrapped the JSON).
  while (upTo.length > 0 && upTo[upTo.length - 1]!.trim() === "```") {
    upTo.pop();
  }
  // Drop trailing blank lines.
  while (upTo.length > 0 && upTo[upTo.length - 1]!.trim() === "") {
    upTo.pop();
  }
  return upTo.join("\n").trim();
}

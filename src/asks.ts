import { writeFileSync } from "node:fs";
import { join } from "node:path";

interface Pending {
  askId: string;
  capturesDir: string;
}

// (channel, thread_ts) -> pending ask. Only one outstanding ask per thread
// at a time; the skill is sequential and won't ask in parallel within one run.
const pending = new Map<string, Pending>();

function key(channel: string, threadTs: string): string {
  return `${channel}|${threadTs}`;
}

export function setPending(channel: string, threadTs: string, p: Pending): void {
  pending.set(key(channel, threadTs), p);
}

export function takePending(channel: string, threadTs: string): Pending | null {
  const k = key(channel, threadTs);
  const p = pending.get(k) ?? null;
  if (p) pending.delete(k);
  return p;
}

export function clearPending(channel: string, threadTs: string): void {
  pending.delete(key(channel, threadTs));
}

// Write the user's reply to the answer file the skill is polling.
export function writeAnswer(p: Pending, text: string): string {
  const path = join(p.capturesDir, `answer-${p.askId}.txt`);
  writeFileSync(path, text, "utf8");
  return path;
}

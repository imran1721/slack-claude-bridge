import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { z } from "zod";
import { SessionThreadSchema, type SessionThread } from "./types.js";

const SessionFileSchema = z.object({
  version: z.literal(1),
  sessions: z.record(z.string(), SessionThreadSchema),
});

interface ReverseIndex {
  // (channel|thread_ts) -> session_id
  threadToSession: Map<string, string>;
}

export interface SessionRegistry {
  path: string;
  sessions: Map<string, SessionThread>;
  reverse: ReverseIndex;
}

function threadKey(channel: string, threadTs: string): string {
  return `${channel}|${threadTs}`;
}

export function loadRegistry(path: string): SessionRegistry {
  const abs = resolve(path);
  const reg: SessionRegistry = {
    path: abs,
    sessions: new Map(),
    reverse: { threadToSession: new Map() },
  };
  if (!existsSync(abs)) return reg;
  try {
    const raw = readFileSync(abs, "utf8");
    const parsed = SessionFileSchema.parse(JSON.parse(raw));
    for (const [sid, st] of Object.entries(parsed.sessions)) {
      reg.sessions.set(sid, st);
      reg.reverse.threadToSession.set(threadKey(st.channel, st.thread_ts), sid);
    }
    console.log(`[sessions] loaded ${reg.sessions.size} mirrored sessions from ${abs}`);
  } catch (err) {
    console.error(`[sessions] failed to load ${abs}:`, err);
  }
  return reg;
}

function persist(reg: SessionRegistry): void {
  const obj = {
    version: 1 as const,
    sessions: Object.fromEntries(reg.sessions),
  };
  try {
    mkdirSync(dirname(reg.path), { recursive: true });
    writeFileSync(reg.path, JSON.stringify(obj, null, 2), "utf8");
  } catch (err) {
    console.error(`[sessions] failed to persist:`, err);
  }
}

export function getBySession(reg: SessionRegistry, sessionId: string): SessionThread | undefined {
  return reg.sessions.get(sessionId);
}

export function getByThread(
  reg: SessionRegistry,
  channel: string,
  threadTs: string,
): SessionThread | undefined {
  const sid = reg.reverse.threadToSession.get(threadKey(channel, threadTs));
  if (!sid) return undefined;
  return reg.sessions.get(sid);
}

export function recordSession(reg: SessionRegistry, st: SessionThread): void {
  reg.sessions.set(st.session_id, st);
  reg.reverse.threadToSession.set(threadKey(st.channel, st.thread_ts), st.session_id);
  persist(reg);
}

export function removeSession(reg: SessionRegistry, sessionId: string): void {
  const st = reg.sessions.get(sessionId);
  if (!st) return;
  reg.sessions.delete(sessionId);
  reg.reverse.threadToSession.delete(threadKey(st.channel, st.thread_ts));
  persist(reg);
}

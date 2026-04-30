import { z } from "zod";

export const DevLoginSchema = z.object({
  email: z.string().min(1),
  password: z.string().min(1),
  sign_in_path: z.string().default("/sign-in"),
});

export const AppConfigSchema = z.object({
  label: z.string().min(1),
  app_token: z.string().startsWith("xapp-"),
  bot_token: z.string().startsWith("xoxb-"),
  cwd: z.string().min(1),
  branch: z.string().optional(),
  dev_url: z.string().url().optional(),
  dev_login: DevLoginSchema.optional(),
});

// Top-level mirror config: identifies which Slack app's bot posts mirror
// messages and which channel they land in. Independent of `apps[].cwd`,
// so the Stop hook works across every workspace on the machine.
export const MirrorConfigSchema = z.object({
  app_id: z.string().startsWith("A"),
  channel: z.string().min(1),
});

export const ConfigSchema = z.object({
  team_id: z.string().startsWith("T"),
  learn_mode: z.boolean().default(false),
  allowed_users: z.array(z.string().startsWith("U")).default([]),
  allowed_channels: z.array(z.string()).default([]),
  claude_bin: z.string().default("claude"),
  // 0 = no total wall-clock cap; only the per-ask idle timeout applies.
  claude_timeout_ms: z.number().int().nonnegative().default(0),
  captures_dir: z.string().default("./captures"),
  // Localhost port the Stop-hook script POSTs to. 0 disables the notify server.
  notify_port: z.number().int().nonnegative().default(8765),
  // Path of the persistent session registry (relative to bridge cwd).
  sessions_path: z.string().default("./sessions.json"),
  mirror: MirrorConfigSchema.optional(),
  apps: z.record(z.string().startsWith("A"), AppConfigSchema),
});

export type DevLogin = z.infer<typeof DevLoginSchema>;
export type AppConfig = z.infer<typeof AppConfigSchema>;
export type MirrorConfig = z.infer<typeof MirrorConfigSchema>;
export type Config = z.infer<typeof ConfigSchema>;

// Final result line the skill emits as the LAST line of stdout.
export const ClaudeResultSchema = z.object({
  type: z.literal("result").optional(),
  summary: z.string(),
  mode: z.enum(["snapshot", "clip", "none"]),
  media: z.array(z.string()).default([]),
});
export type ClaudeResult = z.infer<typeof ClaudeResultSchema>;

// Sentinel line the skill writes mid-run to ask the human a question.
export const AskMessageSchema = z.object({
  type: z.literal("ask"),
  ask_id: z.string().min(1),
  question: z.string().min(1),
});
export type AskMessage = z.infer<typeof AskMessageSchema>;

// POST /notify body sent by the Stop hook each time a mirrored Conductor
// turn ends. The bridge looks up (or creates) a Slack thread keyed by
// session_id and posts the summary text + uploads media files.
export const NotifyMessageSchema = z.object({
  session_id: z.string().min(1),
  cwd: z.string().min(1),
  summary: z.string(),
  media: z.array(z.string()).default([]),
  // Optional human label for the workspace (first line of .slack-mirror).
  // If absent, bridge uses basename(cwd).
  label: z.string().optional(),
});
export type NotifyMessage = z.infer<typeof NotifyMessageSchema>;

// Persistent record: which Slack thread mirrors which Conductor session.
export const SessionThreadSchema = z.object({
  session_id: z.string().min(1),
  app_id: z.string().min(1),
  channel: z.string().min(1),
  thread_ts: z.string().min(1),
  cwd: z.string().min(1),
  label: z.string().min(1),
  enrolled_at: z.number(),
});
export type SessionThread = z.infer<typeof SessionThreadSchema>;

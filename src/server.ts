import { SocketModeClient } from "@slack/socket-mode";
import { loadConfig } from "./config.js";
import { runJob } from "./dispatch.js";
import { takePending, writeAnswer } from "./asks.js";
import { client, postReply } from "./slack.js";
import { loadRegistry, getByThread } from "./sessions.js";
import { startNotifyServer } from "./notify.js";
import { resumeSession } from "./resume.js";

const cfg = loadConfig(process.env.CONFIG_PATH ?? "./config.json");

console.log("slack-bridge starting (Socket Mode)");
console.log(`apps configured: ${Object.keys(cfg.apps).length}`);
console.log(`learn_mode: ${cfg.learn_mode}`);

const registry = loadRegistry(cfg.sessions_path);

if (cfg.notify_port > 0) {
  startNotifyServer({ cfg, registry }, cfg.notify_port);
} else {
  console.log("notify server disabled (notify_port=0)");
}

// Drain a pending ask using the user's reply text. Returns true if we
// consumed the ask (caller should NOT spawn a new run).
async function tryAnswerPendingAsk(
  appCfg: { bot_token: string },
  channel: string,
  threadTs: string,
  text: string,
): Promise<boolean> {
  const pending = takePending(channel, threadTs);
  if (!pending) return false;
  try {
    const path = writeAnswer(pending, text);
    console.log(
      `[answer] thread=${threadTs} id=${pending.askId} wrote=${path} text=${JSON.stringify(text.slice(0, 200))}`,
    );
    const web = client(appCfg.bot_token);
    await postReply(web, channel, threadTs, ":pencil2: got it, continuing…");
  } catch (err) {
    console.error(`[answer] failed to write answer file:`, err);
  }
  return true;
}

// If `threadTs` mirrors a Conductor session, route `text` as the next
// prompt back into that session via `claude -p --resume`. The resumed
// run's Stop hook posts the result back into the same thread.
async function tryResumeMirroredSession(
  appCfg: { bot_token: string; cwd: string },
  channel: string,
  threadTs: string,
  text: string,
): Promise<boolean> {
  const session = getByThread(registry, channel, threadTs);
  if (!session) return false;
  const sidShort = session.session_id.slice(0, 8);
  console.log(
    `[resume] thread=${threadTs} sid=${sidShort} cwd=${session.cwd} ` +
      `text=${JSON.stringify(text.slice(0, 200))}`,
  );
  resumeSession({
    bin: cfg.claude_bin,
    cwd: session.cwd,
    sessionId: session.session_id,
    text,
  });
  try {
    const web = client(appCfg.bot_token);
    await postReply(
      web,
      channel,
      threadTs,
      `:arrows_counterclockwise: forwarded to session \`${sidShort}\` — running…`,
    );
  } catch (err) {
    console.error("[resume] ack post failed:", err);
  }
  return true;
}

// One Socket Mode client per Slack app.
for (const [appId, appCfg] of Object.entries(cfg.apps)) {
  const sm = new SocketModeClient({ appToken: appCfg.app_token });

  sm.on("app_mention", async ({ event, body, ack }) => {
    await ack();

    if (!event?.user || !event?.text || !event?.channel || !event?.ts) {
      console.warn(`[${appCfg.label}] app_mention missing fields`);
      return;
    }

    const teamId: string | undefined = body?.team_id;
    if (teamId && teamId !== cfg.team_id) {
      console.warn(`[${appCfg.label}] wrong team_id=${teamId}`);
      return;
    }

    if (cfg.allowed_channels.length > 0 && !cfg.allowed_channels.includes(event.channel)) {
      console.warn(`[${appCfg.label}] channel not allowed: ${event.channel}`);
      return;
    }
    if (
      !cfg.learn_mode &&
      cfg.allowed_users.length > 0 &&
      !cfg.allowed_users.includes(event.user)
    ) {
      console.warn(`[${appCfg.label}] user not allowed: ${event.user}`);
      return;
    }
    if (cfg.learn_mode) {
      console.log(
        `[learn] app=${appId} user=${event.user} channel=${event.channel} ` +
          `(add to allowed_users + allowed_channels in config.json, then set learn_mode=false)`,
      );
    }

    const prompt = stripBotMention(event.text).trim();
    if (!prompt) {
      console.warn(`[${appCfg.label}] empty prompt after stripping mention`);
      return;
    }

    const threadTs = event.thread_ts ?? event.ts;
    if (event.thread_ts) {
      // 1) Pending ask in this thread? Treat the mention as the answer.
      const consumedAsk = await tryAnswerPendingAsk(appCfg, event.channel, threadTs, prompt);
      if (consumedAsk) {
        console.log(
          `[${appCfg.label}] mention in thread ${threadTs} resolved pending ask; skipping new run`,
        );
        return;
      }
      // 2) Mirrored session in this thread? Forward as next prompt.
      const forwarded = await tryResumeMirroredSession(appCfg, event.channel, threadTs, prompt);
      if (forwarded) {
        console.log(
          `[${appCfg.label}] mention in thread ${threadTs} forwarded to mirrored session`,
        );
        return;
      }
    }

    runJob({
      cfg,
      app: appCfg,
      appId,
      userId: event.user,
      channelId: event.channel,
      ts: event.ts,
      threadTs,
      prompt,
    }).catch((err) => console.error(`[${appCfg.label}] runJob crashed:`, err));
  });

  // Plain thread replies (no @-mention) — also used to resolve pending asks
  // and to forward into mirrored sessions.
  sm.on("message", async ({ event, ack }) => {
    await ack();

    if (!event) return;
    if (event.bot_id || event.subtype === "bot_message") return;
    if (event.subtype) return; // skip edits, deletes, channel-join, etc.
    if (!event.thread_ts || !event.channel || !event.text) return;
    if (event.user && cfg.allowed_users.length > 0 && !cfg.allowed_users.includes(event.user)) {
      return;
    }

    // If the message also has an @-mention to the bot, app_mention will
    // have fired too and handled it; skip here to avoid double-write.
    if (looksLikeBotMention(event.text)) return;

    const text = stripBotMention(event.text).trim();
    if (!text) return;

    // 1) Pending ask wins — short, in-flight conversations are highest priority.
    const consumedAsk = await tryAnswerPendingAsk(appCfg, event.channel, event.thread_ts, text);
    if (consumedAsk) return;

    // 2) Mirrored session for this thread — forward as next prompt.
    await tryResumeMirroredSession(appCfg, event.channel, event.thread_ts, text);
  });

  sm.on("connected", () => console.log(`[${appCfg.label}] socket connected`));
  sm.on("disconnected", () => console.log(`[${appCfg.label}] socket disconnected`));
  sm.on("error", (err) => console.error(`[${appCfg.label}] socket error:`, err));

  sm.start().catch((err) => {
    console.error(`[${appCfg.label}] failed to start socket:`, err);
    process.exit(1);
  });
}

// "<@U07BOTID> redesign the upload card" -> "redesign the upload card"
function stripBotMention(text: string): string {
  return text.replace(/<@[UW][A-Z0-9]+>/g, "").trim();
}

function looksLikeBotMention(text: string): boolean {
  return /<@[UW][A-Z0-9]+>/.test(text);
}

process.on("SIGINT", () => {
  console.log("\nshutting down");
  process.exit(0);
});
process.on("SIGTERM", () => process.exit(0));

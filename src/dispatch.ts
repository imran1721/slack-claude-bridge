import { join, resolve } from "node:path";
import type { AppConfig, Config, ClaudeResult } from "./types.js";
import { runClaude } from "./runner.js";
import {
  client,
  postReply,
  uploadMedia,
  reactQueued,
  reactDone,
  reactError,
} from "./slack.js";
import { setPending, clearPending } from "./asks.js";
import { chunkText, SLACK_CHUNK } from "./util.js";

export interface Job {
  cfg: Config;
  app: AppConfig;
  appId: string;
  userId: string;
  channelId: string;
  ts: string;
  threadTs: string;
  prompt: string;
}

export async function runJob(job: Job): Promise<void> {
  const web = client(job.app.bot_token);
  await reactQueued(web, job.channelId, job.ts);

  console.log(
    `[dispatch] app=${job.appId} label=${job.app.label} user=${job.userId} ` +
      `channel=${job.channelId} ts=${job.ts} prompt=${JSON.stringify(job.prompt)}`,
  );

  const capturesDir = join(job.app.cwd, "captures");

  try {
    const outcome = await runClaude({
      prompt: job.prompt,
      cwd: job.app.cwd,
      bin: job.cfg.claude_bin,
      timeoutMs: job.cfg.claude_timeout_ms,
      devUrl: job.app.dev_url,
      devLogin: job.app.dev_login,
      onAsk: (ask) => {
        setPending(job.channelId, job.threadTs, {
          askId: ask.ask_id,
          capturesDir,
        });
        console.log(
          `[ask] app=${job.appId} thread=${job.threadTs} id=${ask.ask_id} q=${JSON.stringify(ask.question)}`,
        );
        postReply(web, job.channelId, job.threadTs, `:question: ${ask.question}`).catch(
          (err) => console.error(`[ask] postReply failed:`, err),
        );
      },
    });

    clearPending(job.channelId, job.threadTs);

    if (!outcome.ok || !outcome.result) {
      await postReply(
        web,
        job.channelId,
        job.threadTs,
        [
          `:warning: Claude run did not return a parseable result.`,
          `Exit: \`${outcome.exitCode}\``,
          outcome.error ? `Error: \`\`\`${outcome.error}\`\`\`` : "",
          outcome.rawTail ? `Last line: \`\`\`${outcome.rawTail.slice(0, 500)}\`\`\`` : "",
        ]
          .filter(Boolean)
          .join("\n"),
      );
      await reactError(web, job.channelId, job.ts);
      return;
    }

    const result: ClaudeResult = outcome.result;
    const header = `*${job.app.label}* — ${result.mode}`;
    const fullText = outcome.body && outcome.body.length > 0
      ? `${header}\n${outcome.body}`
      : `${header}\n${result.summary}`;

    for (const chunk of chunkText(fullText, SLACK_CHUNK)) {
      await postReply(web, job.channelId, job.threadTs, chunk);
    }

    for (const m of result.media) {
      const abs = resolve(job.app.cwd, m);
      await uploadMedia(web, job.channelId, job.threadTs, abs);
    }
    await reactDone(web, job.channelId, job.ts);
  } catch (err) {
    clearPending(job.channelId, job.threadTs);
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[dispatch] uncaught:`, err);
    await postReply(
      web,
      job.channelId,
      job.threadTs,
      `:rotating_light: Bridge error: \`${msg}\``,
    );
    await reactError(web, job.channelId, job.ts);
  }
}

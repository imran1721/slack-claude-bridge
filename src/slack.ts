import { WebClient } from "@slack/web-api";
import { existsSync } from "node:fs";
import { basename } from "node:path";

export function client(botToken: string): WebClient {
  return new WebClient(botToken);
}

export async function postReply(
  web: WebClient,
  channel: string,
  thread_ts: string,
  text: string,
): Promise<void> {
  await web.chat.postMessage({ channel, thread_ts, text });
}

export async function uploadMedia(
  web: WebClient,
  channel: string,
  thread_ts: string,
  filePath: string,
  initialComment?: string,
): Promise<void> {
  if (!existsSync(filePath)) {
    await postReply(web, channel, thread_ts, `:warning: media missing on disk: \`${filePath}\``);
    return;
  }
  await web.files.uploadV2({
    channel_id: channel,
    thread_ts,
    file: filePath,
    filename: basename(filePath),
    initial_comment: initialComment,
  });
}

// React to the user's original message so they see the bridge picked it up.
export async function reactQueued(web: WebClient, channel: string, ts: string): Promise<void> {
  try {
    await web.reactions.add({ channel, name: "eyes", timestamp: ts });
  } catch {
    // react failures are non-fatal
  }
}

export async function reactDone(web: WebClient, channel: string, ts: string): Promise<void> {
  try {
    await web.reactions.add({ channel, name: "white_check_mark", timestamp: ts });
  } catch {
    // ignore
  }
}

export async function reactError(web: WebClient, channel: string, ts: string): Promise<void> {
  try {
    await web.reactions.add({ channel, name: "x", timestamp: ts });
  } catch {
    // ignore
  }
}

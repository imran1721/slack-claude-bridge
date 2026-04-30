import { createServer, type Server } from "node:http";
import { resolve, basename } from "node:path";
import { existsSync } from "node:fs";
import { NotifyMessageSchema, type Config, type NotifyMessage } from "./types.js";
import { client, postReply, uploadMedia } from "./slack.js";
import {
  getBySession,
  recordSession,
  type SessionRegistry,
} from "./sessions.js";
import { chunkText, SLACK_CHUNK } from "./util.js";

export interface NotifyDeps {
  cfg: Config;
  registry: SessionRegistry;
}

export function startNotifyServer(deps: NotifyDeps, port: number): Server {
  const server = createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/notify") {
      res.writeHead(404).end();
      return;
    }
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 5_000_000) {
        res.writeHead(413).end("payload too large");
        req.destroy();
      }
    });
    req.on("end", () => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(body);
      } catch {
        res.writeHead(400).end("invalid json");
        return;
      }
      const result = NotifyMessageSchema.safeParse(parsed);
      if (!result.success) {
        res.writeHead(400).end(JSON.stringify({ error: result.error.message }));
        return;
      }
      handleNotify(deps, result.data)
        .then(() => res.writeHead(200).end("ok"))
        .catch((err) => {
          console.error("[notify] handler error:", err);
          res.writeHead(500).end("error");
        });
    });
    req.on("error", (err) => {
      console.error("[notify] req error:", err);
    });
  });

  server.listen(port, "127.0.0.1", () => {
    console.log(`notify server listening on 127.0.0.1:${port}`);
  });
  server.on("error", (err) => {
    console.error(`[notify] server error:`, err);
  });
  return server;
}

async function handleNotify(deps: NotifyDeps, n: NotifyMessage): Promise<void> {
  const mirror = deps.cfg.mirror;
  if (!mirror) {
    console.warn(`[notify] no top-level mirror config; ignoring (cwd=${n.cwd})`);
    return;
  }
  const app = deps.cfg.apps[mirror.app_id];
  if (!app) {
    console.warn(`[notify] mirror.app_id=${mirror.app_id} not in apps; ignoring`);
    return;
  }
  const channel = mirror.channel;
  const cwdAbs = resolve(n.cwd);
  const label = (n.label && n.label.trim()) || basename(cwdAbs) || "workspace";
  const sidShort = n.session_id.slice(0, 8);

  const web = client(app.bot_token);
  let session = getBySession(deps.registry, n.session_id);
  if (!session) {
    const head = await web.chat.postMessage({
      channel,
      text:
        `:satellite: *${label}* — mirroring session \`${sidShort}\`\n` +
        `\`${cwdAbs}\`\n` +
        `_Reply in this thread to send the next prompt back to the session._`,
    });
    if (!head.ts) {
      console.error(`[notify] chat.postMessage returned no ts; abort`);
      return;
    }
    session = {
      session_id: n.session_id,
      app_id: mirror.app_id,
      channel,
      thread_ts: head.ts,
      cwd: cwdAbs,
      label,
      enrolled_at: Date.now(),
    };
    recordSession(deps.registry, session);
    console.log(
      `[notify] new session=${sidShort} label=${label} thread=${head.ts}`,
    );
  }

  const text = n.summary.trim() || "_(empty turn)_";
  for (const chunk of chunkText(text, SLACK_CHUNK)) {
    await postReply(web, channel, session.thread_ts, chunk);
  }

  for (const m of n.media) {
    const abs = resolve(m);
    if (!existsSync(abs)) {
      console.warn(`[notify] media missing: ${abs}`);
      continue;
    }
    try {
      await uploadMedia(web, channel, session.thread_ts, abs);
    } catch (err) {
      console.error(`[notify] upload failed for ${abs}:`, err);
    }
  }
  console.log(
    `[notify] session=${sidShort} label=${label} thread=${session.thread_ts} ` +
      `text_len=${text.length} media=${n.media.length}`,
  );
}

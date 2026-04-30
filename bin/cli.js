#!/usr/bin/env node
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, resolve, join } from "node:path";
import { existsSync, copyFileSync } from "node:fs";

const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function usage() {
  console.log(`slack-claude-bridge — Slack <-> Claude Code bridge

usage:
  slack-claude-bridge                  start the server (reads ./config.json)
  slack-claude-bridge start            same as above
  slack-claude-bridge init             copy config.example.json into the
                                       current directory as config.json
  slack-claude-bridge hook-path        print the absolute path to
                                       scripts/stop-hook.py (use this in your
                                       Claude Code Stop hook command)
  slack-claude-bridge --help           show this help

env:
  CONFIG_PATH   override path to config.json (default: ./config.json)
`);
}

const cmd = process.argv[2];

if (cmd === "--help" || cmd === "-h" || cmd === "help") {
  usage();
  process.exit(0);
}

if (cmd === "hook-path") {
  console.log(join(PKG_ROOT, "scripts", "stop-hook.py"));
  process.exit(0);
}

if (cmd === "init") {
  const src = join(PKG_ROOT, "config.example.json");
  const dst = resolve(process.cwd(), "config.json");
  if (existsSync(dst)) {
    console.error(`config.json already exists at ${dst} — refusing to overwrite.`);
    process.exit(1);
  }
  copyFileSync(src, dst);
  console.log(`wrote ${dst}`);
  console.log(`edit it, then run: slack-claude-bridge`);
  process.exit(0);
}

if (cmd === undefined || cmd === "start") {
  const serverPath = join(PKG_ROOT, "dist", "server.js");
  if (!existsSync(serverPath)) {
    console.error(
      `server build missing at ${serverPath}\n` +
        `if you're running from source, build first: npm run build`,
    );
    process.exit(1);
  }
  await import(pathToFileURL(serverPath).href);
} else {
  console.error(`unknown command: ${cmd}\n`);
  usage();
  process.exit(1);
}

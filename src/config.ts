import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ConfigSchema, type AppConfig, type Config } from "./types.js";

let cached: Config | null = null;

export function loadConfig(path = "./config.json"): Config {
  if (cached) return cached;
  const abs = resolve(path);
  const raw = readFileSync(abs, "utf8");
  const parsed = ConfigSchema.parse(JSON.parse(raw));
  cached = parsed;
  return parsed;
}

export function getApp(cfg: Config, appId: string): AppConfig | undefined {
  return cfg.apps[appId];
}

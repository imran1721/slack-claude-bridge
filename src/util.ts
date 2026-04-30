// Split a long body into Slack-sized chunks at line boundaries.
// Slack hard-caps a single chat.postMessage at ~40 KB but truncates display
// well before that. 3500 chars is a safe per-message size that renders in
// full without ellipses.
export function chunkText(s: string, max: number): string[] {
  if (s.length <= max) return [s];
  const out: string[] = [];
  const lines = s.split("\n");
  let buf = "";
  for (const line of lines) {
    if (line.length > max) {
      if (buf) {
        out.push(buf);
        buf = "";
      }
      for (let i = 0; i < line.length; i += max) {
        out.push(line.slice(i, i + max));
      }
      continue;
    }
    if (buf.length + 1 + line.length > max) {
      out.push(buf);
      buf = line;
    } else {
      buf = buf ? `${buf}\n${line}` : line;
    }
  }
  if (buf) out.push(buf);
  return out;
}

export const SLACK_CHUNK = 3500;

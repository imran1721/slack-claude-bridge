#!/usr/bin/env python3
"""
Claude Code Stop hook — mirrors the just-finished turn to Slack via the
running slack-bridge.

Gated on a marker file (`.slack-mirror`) in the workspace root (or any
ancestor). Without that file the hook is a silent no-op — safe to install
globally and keep enabled in every workspace.

Marker file format:
  - Empty file → label = basename(cwd).
  - First non-blank line → custom label shown in the Slack thread title.

Reads JSON from stdin (Claude Code Stop hook input):
  { "session_id", "transcript_path", "cwd", ... }

POSTs to http://127.0.0.1:<SLACK_BRIDGE_NOTIFY_PORT>/notify with:
  { "session_id", "cwd", "summary", "media": [absolute paths], "label" }

Exits 0 on success, on bridge unreachable, and on most errors — never
blocks Claude.
"""
from __future__ import annotations

import json
import os
import re
import sys
import urllib.request
from pathlib import Path

PORT_DEFAULT = "8765"
MARKER_FILENAME = ".slack-mirror"
PATH_RE = re.compile(r"[\w./\-~]+\.(?:png|jpg|jpeg|gif|webp|mp4|webm|mov)\b")
MEDIA_MAX_BYTES = 20 * 1024 * 1024


def err(msg: str) -> None:
    sys.stderr.write(f"[slack-mirror-hook] {msg}\n")


def read_input() -> dict:
    try:
        return json.load(sys.stdin)
    except Exception as e:  # noqa: BLE001
        err(f"failed to parse stdin JSON: {e}")
        sys.exit(0)


def find_workspace_root(cwd: str, transcript_path: str) -> str:
    if cwd and os.path.isdir(cwd):
        return cwd
    return os.path.dirname(transcript_path)


def find_marker(root: str) -> Path | None:
    p = Path(root).resolve()
    for ancestor in [p, *p.parents]:
        m = ancestor / MARKER_FILENAME
        if m.exists():
            return m
    return None


def read_label(marker: Path) -> str:
    try:
        for line in marker.read_text(encoding="utf-8").splitlines():
            s = line.strip()
            if s:
                return s
    except Exception:
        pass
    return ""


def load_transcript(path: str) -> list[dict]:
    out: list[dict] = []
    try:
        with open(path, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    out.append(json.loads(line))
                except Exception:
                    continue
    except FileNotFoundError:
        err(f"transcript not found: {path}")
    except Exception as e:  # noqa: BLE001
        err(f"transcript read error: {e}")
    return out


def extract_assistant_text(events: list[dict], from_idx: int) -> str:
    for i in range(len(events) - 1, from_idx, -1):
        ev = events[i]
        if ev.get("type") != "assistant":
            continue
        msg = ev.get("message", {})
        content = msg.get("content", []) or []
        if isinstance(content, str):
            return content
        chunks: list[str] = []
        for block in content:
            if isinstance(block, dict) and block.get("type") == "text":
                t = block.get("text", "")
                if isinstance(t, str):
                    chunks.append(t)
        if chunks:
            return "\n".join(chunks).strip()
    return ""


def find_last_user_idx(events: list[dict]) -> int:
    for i in range(len(events) - 1, -1, -1):
        if events[i].get("type") == "user":
            return i
    return -1


def collect_media(events: list[dict], from_idx: int, root: str) -> list[str]:
    seen: dict[str, None] = {}
    root_abs = os.path.realpath(root)
    for ev in events[from_idx + 1 :]:
        try:
            blob = json.dumps(ev, ensure_ascii=False)
        except Exception:
            continue
        for m in PATH_RE.finditer(blob):
            p = m.group(0)
            if p.startswith("./"):
                p = p[2:]
            if p.startswith("~"):
                p = os.path.expanduser(p)
            if not os.path.isabs(p):
                p = os.path.join(root_abs, p)
            try:
                p = os.path.realpath(p)
            except Exception:
                continue
            if not (p == root_abs or p.startswith(root_abs + os.sep)):
                continue
            if not os.path.isfile(p):
                continue
            try:
                if os.path.getsize(p) > MEDIA_MAX_BYTES:
                    continue
            except OSError:
                continue
            seen.setdefault(p, None)
    return list(seen.keys())


def main() -> int:
    inp = read_input()
    session_id = inp.get("session_id")
    transcript_path = inp.get("transcript_path")
    cwd = inp.get("cwd") or ""
    if not session_id or not transcript_path:
        err("missing session_id or transcript_path; skipping")
        return 0

    root = find_workspace_root(cwd, transcript_path)
    marker = find_marker(root)
    if marker is None:
        return 0  # not enrolled; silent no-op

    label = read_label(marker)

    events = load_transcript(transcript_path)
    if not events:
        return 0
    last_user = find_last_user_idx(events)
    summary = extract_assistant_text(events, last_user)
    media = collect_media(events, last_user, root)

    if not summary and not media:
        return 0

    payload: dict = {
        "session_id": session_id,
        "cwd": root,
        "summary": summary,
        "media": media,
    }
    if label:
        payload["label"] = label

    port = os.environ.get("SLACK_BRIDGE_NOTIFY_PORT", PORT_DEFAULT)
    url = f"http://127.0.0.1:{port}/notify"
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            resp.read()
    except Exception as e:  # noqa: BLE001
        err(f"notify post failed ({url}): {e}")
        return 0
    return 0


if __name__ == "__main__":
    sys.exit(main())

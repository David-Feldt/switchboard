#!/usr/bin/env node
/**
 * Called by Claude Code hooks (event JSON on stdin) and Codex `notify` (event JSON as last argv).
 * Appends the event to $SB_STATE_DIR/events/<session>.jsonl (default ~/.switchboard), which the server reads.
 * Must never block or fail the agent.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

try {
  const [, , agent, event, argJson] = process.argv;
  const id = process.env.SB_SESSION_ID ?? process.env.GT_SESSION_ID; // GT_ = pre-rename sessions
  if (id && /^[a-z0-9-]+$/.test(id)) {
    let payload: unknown = {};
    try {
      const raw = argJson ?? (process.stdin.isTTY ? "" : fs.readFileSync(0, "utf8"));
      payload = raw ? JSON.parse(raw) : {};
    } catch { /* ignore */ }
    const dir = path.join(process.env.SB_STATE_DIR || path.join(os.homedir(), ".switchboard"), "events");
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, `${id}.jsonl`), JSON.stringify({ ts: Date.now(), agent, event, payload }) + "\n");
  }
} catch { /* never fail the agent */ }

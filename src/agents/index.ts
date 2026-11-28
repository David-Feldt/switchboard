import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config, STATE_DIR } from "../config.js";

export type Agent = "claude" | "codex";

const RELAY = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "hook-relay.js");
const NODE = process.execPath;

export const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export interface LaunchOpts { id: string; prompt?: string; model?: string; skipPermissions?: boolean }

/** Per-session Claude settings file that wires hooks to the relay; global settings stay untouched. */
function claudeSettingsFile(id: string): string {
  const relay = (event: string) => ({ type: "command", command: `${shq(NODE)} ${shq(RELAY)} claude ${event}`, timeout: 10 });
  const hooks: Record<string, unknown[]> = {};
  for (const ev of ["SessionStart", "UserPromptSubmit", "Notification", "Stop", "SessionEnd", "PreToolUse"]) {
    hooks[ev] = [{ ...(ev === "PreToolUse" ? { matcher: "*" } : {}), hooks: [relay(ev)] }];
  }
  const file = path.join(STATE_DIR, "sessions", `${id}.claude-settings.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ hooks }, null, 2));
  return file;
}

export function launchCommand(agent: Agent, o: LaunchOpts): string {
  if (o.skipPermissions && !config.allowSkipPermissions)
    throw new Error("skip_permissions is disabled (set SB_ALLOW_SKIP_PERMISSIONS=true to allow)");
  const parts: string[] = [];
  if (agent === "claude") {
    parts.push(config.claudeBin, "--settings", shq(claudeSettingsFile(o.id)));
    if (o.model) parts.push("--model", shq(o.model));
    if (o.skipPermissions) parts.push("--dangerously-skip-permissions");
  } else {
    // codex calls notify with the event JSON appended as the last argv entry
    parts.push(config.codexBin, "-c", shq(`notify=${JSON.stringify([NODE, RELAY, "codex", "notify"])}`),
      "-c", "check_for_update_on_startup=false"); // an update dialog would swallow remote prompts
    if (o.model) parts.push("-m", shq(o.model));
    if (o.skipPermissions) parts.push("--dangerously-bypass-approvals-and-sandbox");
  }
  if (o.prompt) parts.push("--", shq(o.prompt));
  return parts.join(" ");
}

/** Keys that answer each agent's approval dialog. */
export function approvalKeys(agent: Agent, answer: "approve" | "approve_always" | "deny"): string[] {
  if (agent === "claude") return { approve: ["1"], approve_always: ["2"], deny: ["Escape"] }[answer];
  return { approve: ["y"], approve_always: ["a"], deny: ["Escape"] }[answer];
}

/** Last N assistant text messages from a Claude Code transcript JSONL. */
export function readClaudeTranscript(file: string, n = 3): string[] {
  let raw: string;
  try { raw = fs.readFileSync(file, "utf8"); } catch { return []; }
  const msgs: string[] = [];
  for (const line of raw.split("\n")) {
    if (!line.includes('"assistant"')) continue;
    try {
      const j = JSON.parse(line);
      if (j.type !== "assistant") continue;
      const text = (j.message?.content ?? []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n").trim();
      if (text) msgs.push(text);
    } catch { /* partial line */ }
  }
  return msgs.slice(-n);
}

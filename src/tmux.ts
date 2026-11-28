import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { config } from "./config.js";

const run = promisify(execFile);
const tmux = async (...args: string[]) =>
  (await run(config.tmuxBin, args, { maxBuffer: 16 * 1024 * 1024 })).stdout;

export const PREFIX = "sb-";

export async function hasSession(name: string): Promise<boolean> {
  try { await tmux("has-session", "-t", `=${name}`); return true; } catch { return false; }
}

export async function listSessions(): Promise<string[]> {
  try {
    const out = await tmux("list-sessions", "-F", "#{session_name}");
    return out.split("\n").filter((s) => s.startsWith(PREFIX));
  } catch { return []; } // no server running
}

/** Start a detached session running `command` (a shell string) in `cwd`. */
export async function newSession(name: string, cwd: string, command: string, env: Record<string, string>) {
  const envArgs = Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
  // One tmux invocation so remain-on-exit is set before the command could exit;
  // it keeps the pane around after the agent exits so its final output can still be read.
  await tmux("new-session", "-d", "-s", name, "-c", cwd, "-x", "200", "-y", "50", ...envArgs, command,
    ";", "set-option", "-w", "-t", `=${name}:`, "remain-on-exit", "on");
}

/** Type literal text (no Enter). */
export async function sendText(name: string, text: string) {
  await tmux("send-keys", "-t", `=${name}:`, "-l", text);
}

/** Send tmux key names, e.g. "Enter", "Escape", "C-c", "Down". */
export async function sendKeys(name: string, ...keys: string[]) {
  await tmux("send-keys", "-t", `=${name}:`, ...keys);
}

/** Paste a (possibly multi-line) block via a tmux buffer, using bracketed paste so TUIs don't submit early. */
export async function pasteText(name: string, text: string) {
  const buf = `sb-paste-${process.pid}`;
  await new Promise<void>((resolve, reject) => {
    const p = execFile(config.tmuxBin, ["load-buffer", "-b", buf, "-"], (err) => (err ? reject(err) : resolve()));
    p.stdin!.end(text);
  });
  await tmux("paste-buffer", "-p", "-d", "-b", buf, "-t", `=${name}:`);
}

/** Capture the visible pane plus `scrollback` lines of history, ANSI-free. */
export async function capture(name: string, scrollback = 0): Promise<string> {
  const args = ["capture-pane", "-p", "-J", "-t", `=${name}:`];
  if (scrollback > 0) args.push("-S", `-${scrollback}`);
  return (await tmux(...args)).replace(/\s+$/g, "");
}

export async function paneInfo(name: string): Promise<{ dead: boolean; exitStatus?: number; command: string }> {
  const out = await tmux("display-message", "-p", "-t", `=${name}:`, "#{pane_dead}\t#{pane_dead_status}\t#{pane_current_command}");
  const [dead, status, command] = out.trim().split("\t");
  return { dead: dead === "1", exitStatus: status ? Number(status) : undefined, command };
}

export async function killSession(name: string) {
  await tmux("kill-session", "-t", `=${name}`);
}

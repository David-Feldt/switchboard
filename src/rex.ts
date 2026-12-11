import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { config } from "./config.js";

const run = promisify(execFile);
const rex = async (...args: string[]) =>
  (await run(config.rexBin, args, { maxBuffer: 64 * 1024 * 1024 })).stdout;
const rexJson = async (...args: string[]) => JSON.parse(await rex(...args));

/** Where one agent lives in Rex: its session and the terminal block running the agent. */
export interface RexTarget { session: string; block: string }

/**
 * Create a session named `label` with one terminal running `command` (argv) in `cwd`. The terminal stays after
 * the agent exits. The label is only for display; callers track the session by the returned IDs.
 */
export async function newSession(label: string, cwd: string, command: string[]): Promise<RexTarget> {
  const req = {
    label: label.slice(0, 128), // Rex's limit
    initial_windows: [{
      layout: { block: { flavor: "com.superlogical.terminal.shell", options: {
        cwd, command, size: { columns: 200, rows: 50 }, exit: { on_completion: false },
      } } },
    }],
  };
  const res = await rexJson("api", "call", "session.create", JSON.stringify(req));
  return { session: res.session_id, block: res.initial_windows[0].block_ids[0] };
}

export async function hasSession(t: RexTarget): Promise<boolean> {
  try { await rex("session", "inspect", t.session, "--json"); return true; } catch { return false; }
}

/** Only a vanished Rex target is an exited session; connection and permission errors must surface. */
export function isMissingTarget(error: unknown): boolean {
  const stderr = (error as { stderr?: unknown } | null)?.stderr;
  return typeof stderr === "string" && /^Error: (?:block|session) target "[^"\n]+" not found\s*$/m.test(stderr);
}

/** Type literal text (no Enter). */
export async function sendText(t: RexTarget, text: string) {
  await rex("send", "-b", t.block, "--", text);
}

/** Press keys. Accepts Rex names (`enter`, `ctrl+c`) and the tmux-style names agents and menus use (`Enter`, `C-c`). */
export async function sendKeys(t: RexTarget, ...keys: string[]) {
  await rex("send-key", "-b", t.block, ...keys.map(toRexKey));
}

/** Paste a (possibly multi-line) block as a paste event, so TUIs using bracketed paste don't submit early. */
export async function pasteText(t: RexTarget, text: string) {
  const ev = { block_id: t.block, event: { type: "paste", payload: { text } } };
  await rex("api", "call", "-s", t.session, "block.event", JSON.stringify(ev));
}

/** The visible screen plus `scrollback` lines of history, ANSI-free. */
export async function capture(t: RexTarget, scrollback = 0): Promise<string> {
  const [out, size] = await Promise.all([
    rex("capture", "-b", t.block),
    rexJson("block", "call", "-b", t.block, "size").catch(() => ({ rows: 50 })),
  ]);
  return screenTail(out, Number(size.rows) || 50, scrollback);
}

export async function paneInfo(t: RexTarget): Promise<{ dead: boolean; exitStatus?: number; command: string }> {
  const p = await rexJson("block", "call", "-b", t.block, "process");
  return { dead: p.last_exit != null, exitStatus: p.last_exit?.exit_code, command: p.foreground?.name ?? "" };
}

/** Every session on the Rex server, with its display label. */
export async function listSessions(): Promise<{ session: string; label: string }[]> {
  const { sessions = [] } = await rexJson("ls", "--json");
  return sessions.map((s: any) => ({ session: s.session_id, label: s.label ?? "" }));
}

const TERMINAL = "com.superlogical.terminal.shell";

/** IDs of the terminal blocks in `session inspect --json` output, found anywhere in its window/layer tree. */
export function terminalBlocks(inspect: unknown): string[] {
  const out: string[] = [];
  const walk = (n: any) => {
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (!n || typeof n !== "object") return;
    if (typeof n.block_id === "string" && n.flavor === TERMINAL && !out.includes(n.block_id)) out.push(n.block_id);
    Object.values(n).forEach(walk);
  };
  walk(inspect);
  return out;
}

export async function sessionTerminals(session: string): Promise<string[]> {
  return terminalBlocks(await rexJson("session", "inspect", session, "--json"));
}

export interface Foreground { pid: number; agent?: "claude" | "codex"; cwd?: string }

/** Which agent, if any, a block's `process` result shows in the foreground. */
export function foregroundOf(p: any): Foreground | undefined {
  const f = p?.foreground;
  if (p?.last_exit != null || !f?.pid) return undefined;
  const names = [f.argv0, f.invoked_path, f.path, f.name].filter(Boolean)
    .map((s: string) => s.split("/").pop()!.replace(/^-/, ""));
  const agent = names.find((n: string) => n === "claude" || n === "codex") as Foreground["agent"];
  return { pid: f.pid, agent, cwd: f.cwd };
}

export async function foreground(block: string): Promise<Foreground | undefined> {
  return foregroundOf(await rexJson("block", "call", "-b", block, "process"));
}

export async function killSession(t: RexTarget) {
  await rex("kill", t.session);
}

/** Show the session in the Rex app (SB_REX_CLIENT, or the first connected app). */
export async function showSession(t: RexTarget): Promise<string> {
  let client = config.rexClient;
  if (!client) {
    const { clients = [] } = await rexJson("client", "ls", "--json");
    const app = clients.find((c: any) => c.info?.kind === "app" && c.connection_state === "connected");
    if (!app) throw new Error("No Rex app is connected. Open Rex on the Mac first.");
    client = app.client_id;
  }
  await rex("-C", client, "do", "session.select", `session_id=${t.session}`);
  return client;
}

const NAMED: Record<string, string> = {
  enter: "enter", escape: "escape", up: "up", down: "down", left: "left", right: "right",
  tab: "tab", space: "space", bspace: "backspace", backspace: "backspace",
};

/** Convert a tmux key name to Rex's key syntax; anything else passes through unchanged. */
export function toRexKey(key: string): string {
  const named = NAMED[key.toLowerCase()];
  if (named) return named;
  const mod = key.match(/^([CM])-(.+)$/);
  if (mod) return `${mod[1] === "C" ? "ctrl" : "alt"}+${toRexKey(mod[2]).toLowerCase()}`;
  if (/^[A-Z]$/.test(key)) return `shift+${key.toLowerCase()}`; // send-key reads bare letters as lowercase
  return key;
}

/**
 * Rex captures scrollback plus screen with blank rows below the last line left out, so the screen is
 * taken to be the last `rows` lines. After a screen clear this can include some older scrollback.
 */
export function screenTail(captured: string, rows: number, scrollback = 0): string {
  const lines = captured.replace(/\n$/, "").split("\n");
  return lines.slice(-(rows + scrollback)).join("\n").replace(/\s+$/g, "");
}

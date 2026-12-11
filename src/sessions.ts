import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { STATE_DIR } from "./config.js";
import * as rex from "./rex.js";
import { classifyPane, extractPrompt, type Status } from "./status.js";
import { type Agent, claudeProcessInfo, launchCommand, readClaudeTranscript, shq } from "./agents/index.js";

export interface SessionMeta {
  id: string;            // short id, shown to the user and used by hooks (SB_SESSION_ID)
  rex: rex.RexTarget;    // Rex session and the terminal block running the agent
  agent: Agent;
  cwd: string;
  project: string;
  label?: string;
  createdAt: number;
  initialPrompt?: string;
  external?: boolean;    // found running in Rex, not started by Switchboard (no hooks; never saved)
  pid?: number;          // external only: the agent process found in the terminal
}

export interface HookEvent { ts: number; agent: string; event: string; payload: any }

export interface SessionView extends SessionMeta {
  status: Status;
  lastActivity: number;
  lastEvent?: string;
  lastAssistantMessage?: string;
  pendingPrompt?: string;
  notification?: string;
  transcriptPath?: string;
}

const STATE_FILE = path.join(STATE_DIR, "sessions.json");
const EVENTS_DIR = path.join(STATE_DIR, "events");

function load(): Record<string, SessionMeta> {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, "utf8")); } catch { return {}; }
}
function save(all: Record<string, SessionMeta>) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(all, null, 2), { mode: 0o600 });
}

export function readEvents(id: string): HookEvent[] {
  try {
    return fs.readFileSync(path.join(EVENTS_DIR, `${id}.jsonl`), "utf8").split("\n").filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean)
      .filter((e: HookEvent) => !isCodexSideTurn(e));
  } catch { return []; }
}

/** Record input we sent, so turn state (outstanding vs finished) can be derived. */
export function recordInput(id: string, kind: string) {
  fs.mkdirSync(EVENTS_DIR, { recursive: true });
  fs.appendFileSync(path.join(EVENTS_DIR, `${id}.jsonl`), JSON.stringify({ ts: Date.now(), agent: "gt", event: "gt_input", payload: { kind } }) + "\n");
}

const isStop = (e: HookEvent) => e.event === "Stop" || e.event === "notify";
const isInput = (e: HookEvent) => e.event === "gt_input" || e.event === "UserPromptSubmit";

/** Timestamps of the latest input sent and latest turn completion. */
export function turnState(id: string): { lastInput: number; lastStop: number } {
  let lastInput = 0, lastStop = 0;
  for (const e of readEvents(id)) {
    if (isInput(e)) lastInput = Math.max(lastInput, e.ts);
    if (isStop(e)) lastStop = Math.max(lastStop, e.ts);
  }
  return { lastInput, lastStop };
}

/** Codex also reports background turns (e.g. generating the thread title); they aren't user-visible work. */
function isCodexSideTurn(e: HookEvent): boolean {
  if (e.agent !== "codex") return false;
  const input = String(e.payload?.["input-messages"]?.[0] ?? "");
  const out = String(e.payload?.["last-assistant-message"] ?? "");
  return /^Generate a (concise|short) (title|summary)/i.test(input) || /^\{"title":/.test(out.trim());
}

/** Resolve "a3f", "claude switchboard", label, or project name to one session. */
export async function find(ref: string): Promise<SessionMeta> {
  const all = [...Object.values(load()), ...(await discover())];
  const r = ref.toLowerCase().trim();
  const hits = all.filter((s) => s.id === r || s.label?.toLowerCase() === r);
  if (hits.length === 1) return hits[0];
  const fuzzy = all.filter((s) => [s.id, s.label ?? "", s.project, `${s.agent} ${s.project}`]
    .some((v) => v.toLowerCase().includes(r)));
  const live = [];
  for (const s of fuzzy) if (await rex.hasSession(s.rex)) live.push(s);
  const pool = live.length ? live : fuzzy;
  if (pool.length === 1) return pool[0];
  if (pool.length > 1) {
    pool.sort((a, b) => b.createdAt - a.createdAt);
    throw new Error(`"${ref}" matches several sessions: ${pool.map((s) => `${s.id} (${s.agent} in ${s.project})`).join(", ")}`);
  }
  throw new Error(`No session "${ref}". Use list_sessions.`);
}

export async function start(o: {
  agent: Agent; cwd: string; prompt?: string; model?: string; label?: string; skipPermissions?: boolean;
}): Promise<SessionMeta> {
  const id = crypto.randomBytes(2).toString("hex");
  const project = path.basename(o.cwd);
  const label = o.label?.toLowerCase();
  const cmd = launchCommand(o.agent, { id, prompt: o.prompt, model: o.model, skipPermissions: o.skipPermissions });
  // Rex runs the command through the user's login shell, so their normal env (nvm, API keys, etc.) is present.
  // Rex can't set env vars on a terminal, so the hook variables are exported here.
  const script = [
    `export SB_SESSION_ID=${shq(id)} SB_STATE_DIR=${shq(STATE_DIR)}`,
    `export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin"`,
    `exec ${cmd}`,
  ].join("; ");
  // The Rex session is named after the spoken label (as given), or the project folder when there is none.
  const target = await rex.newSession(o.label?.trim() || project, o.cwd, ["/bin/sh", "-c", script]);
  const meta: SessionMeta = {
    id, rex: target, agent: o.agent, cwd: o.cwd, project, label, createdAt: Date.now(), initialPrompt: o.prompt,
  };
  const all = load(); all[id] = meta; save(all);
  if (o.prompt) recordInput(id, "start");
  return meta;
}

/**
 * Claude Code / Codex running in Rex terminals that Switchboard didn't start, e.g. opened by hand in the Rex app.
 * Their ids come from the terminal block, so they stay the same between calls.
 */
export async function discover(): Promise<SessionMeta[]> {
  const managed = Object.values(load());
  const mine = new Set(managed.map((s) => s.rex?.block));
  const taken = new Set(managed.map((s) => s.id));
  let all: { session: string; label: string }[];
  try { all = await rex.listSessions(); } catch { return []; }
  const perSession = await Promise.all(all.map(async ({ session, label }) => {
    const blocks = (await rex.sessionTerminals(session).catch(() => [] as string[])).filter((b) => !mine.has(b));
    return Promise.all(blocks.map(async (block) => {
      const fg = await rex.foreground(block).catch(() => undefined);
      return fg?.agent ? { session, label, block, fg } : undefined;
    }));
  }));
  const found: SessionMeta[] = [];
  for (const hit of perSession.flat()) {
    if (!hit) continue;
    const hex = hit.block.replace(/^block:/, "").replace(/[^0-9a-f]/gi, "").toLowerCase();
    let id = hex.slice(-4);
    if (taken.has(id)) id = hex.slice(-6);
    taken.add(id);
    const cwd = hit.fg.cwd ?? "";
    const claude = hit.fg.agent === "claude" ? claudeProcessInfo(hit.fg.pid) : {};
    found.push({
      id, rex: { session: hit.session, block: hit.block }, agent: hit.fg.agent!, cwd,
      project: path.basename(cwd) || "unknown folder", label: hit.label.toLowerCase() || undefined,
      createdAt: claude.startedAt ?? 0, external: true, pid: hit.fg.pid,
    });
  }
  return found;
}

export async function view(meta: SessionMeta): Promise<SessionView> {
  const events = readEvents(meta.id);
  const v: SessionView = { ...meta, status: "exited", lastActivity: meta.createdAt };
  for (const e of events) {
    v.lastActivity = Math.max(v.lastActivity, e.ts);
    v.lastEvent = e.event;
    const p = e.payload ?? {};
    if (p.transcript_path) v.transcriptPath = p.transcript_path;
    if (e.event === "Notification") v.notification = p.message;
    if (e.event === "UserPromptSubmit" || e.event === "Stop") v.notification = undefined;
    if (p["last-assistant-message"]) v.lastAssistantMessage = p["last-assistant-message"]; // codex notify
  }
  if (meta.external && meta.agent === "claude" && meta.pid) {
    v.transcriptPath = claudeProcessInfo(meta.pid).transcriptPath;
    try { if (v.transcriptPath) v.lastActivity = Math.max(v.lastActivity, fs.statSync(v.transcriptPath).mtimeMs); } catch { /* gone */ }
  }
  if (meta.agent === "claude" && v.transcriptPath) {
    v.lastAssistantMessage = readClaudeTranscript(v.transcriptPath, 1)[0] ?? v.lastAssistantMessage;
  }
  let screen: string;
  try {
    if (!meta.rex || !(await rex.hasSession(meta.rex))) return v;
    if (meta.external) {
      // The terminal outlives the agent: once it quits (or another program takes over), the session has exited.
      const fg = await rex.foreground(meta.rex.block).catch(() => undefined);
      if (fg?.pid !== meta.pid) return v;
    } else if ((await rex.paneInfo(meta.rex)).dead) return v;
    screen = await rex.capture(meta.rex);
  } catch (error) {
    // A pane can close while its parent session survives, including between inspection and capture.
    if (rex.isMissingTarget(error)) return v;
    throw error;
  }
  v.status = screen.trim() === "" ? "starting" : classifyPane(screen);
  if (v.status === "needs_approval") v.pendingPrompt = extractPrompt(screen);
  return v;
}

/** All known sessions plus discovered ones; drops dead entries older than a day. */
export async function list(includeExited = false): Promise<SessionView[]> {
  const all = load();
  const views: SessionView[] = [];
  let dirty = false;
  for (const meta of Object.values(all)) {
    const v = await view(meta);
    if (v.status === "exited" && Date.now() - v.lastActivity > 24 * 3600_000) { delete all[meta.id]; dirty = true; continue; }
    if (v.status !== "exited" || includeExited) views.push(v);
  }
  if (dirty) save(all);
  for (const meta of await discover()) {
    const v = await view(meta);
    if (v.status !== "exited") views.push(v);
  }
  return views.sort((a, b) => b.lastActivity - a.lastActivity);
}

export async function kill(meta: SessionMeta) {
  if (meta.external) {
    // Not ours: stop only the agent and leave the user's terminal and Rex session alone.
    const fg = await rex.foreground(meta.rex.block).catch(() => undefined);
    if (fg?.pid !== meta.pid || !meta.pid) throw new Error(`Session ${meta.id} has already exited.`);
    process.kill(meta.pid, "SIGTERM");
    fs.rmSync(path.join(EVENTS_DIR, `${meta.id}.jsonl`), { force: true });
    return;
  }
  if (meta.rex && (await rex.hasSession(meta.rex))) await rex.killSession(meta.rex);
  const all = load(); delete all[meta.id]; save(all);
  await new Promise((r) => setTimeout(r, 1500)); // let the agent's SessionEnd hook land before deleting its event log
  for (const f of [path.join(EVENTS_DIR, `${meta.id}.jsonl`), path.join(STATE_DIR, "sessions", `${meta.id}.claude-settings.json`)])
    fs.rmSync(f, { force: true });
}

export function transcript(v: SessionView, n: number): string[] {
  if (v.agent === "claude" && v.transcriptPath) return readClaudeTranscript(v.transcriptPath, n);
  return readEvents(v.id).map((e) => e.payload?.["last-assistant-message"]).filter(Boolean).slice(-n);
}

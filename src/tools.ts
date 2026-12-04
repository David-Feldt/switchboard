import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import * as sessions from "./sessions.js";
import * as tmux from "./tmux.js";
import * as ghostty from "./ghostty.js";
import { listProjects, resolveProject } from "./projects.js";
import { approvalKeys } from "./agents/index.js";
import { stripAnsi, parseMenu, pickOption, menuKeys } from "./status.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const fail = (e: unknown) => ({ content: [{ type: "text" as const, text: `Error: ${(e as Error).message ?? e}` }], isError: true });
const ago = (ts: number) => {
  const s = Math.round((Date.now() - ts) / 1000);
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`;
};
const clip = (s: string | undefined, n: number) => (!s ? "" : s.length > n ? s.slice(0, n) + "…" : s);

function describe(v: sessions.SessionView, verbose = false): string {
  const head = `[${v.id}] ${v.agent} in ${v.project}${v.label ? ` "${v.label}"` : ""} — ${v.status.replace("_", " ")}, active ${ago(v.lastActivity)}`;
  const lines = [head];
  if (v.pendingPrompt) lines.push(`  Waiting on approval:\n${v.pendingPrompt.split("\n").map((l) => "    " + l).join("\n")}`);
  else if (v.notification) lines.push(`  Notice: ${v.notification}`);
  if (v.lastAssistantMessage) lines.push(`  Last reply: ${clip(v.lastAssistantMessage.replace(/\s+/g, " "), verbose ? 1500 : 200)}`);
  return lines.join("\n");
}

/** Wraps a tool body so errors become readable tool errors instead of protocol failures. */
const safe = <A,>(fn: (a: A) => Promise<ReturnType<typeof text>>) => async (a: A) => {
  try { return await fn(a); } catch (e) { return fail(e); }
};

const SESSION = z.string().describe("Session id (e.g. 'a3f9'), label, or project name");

export function registerTools(server: McpServer) {
  server.registerTool("list_projects", {
    description: "List project folders that sessions can be started in.",
    inputSchema: { filter: z.string().optional().describe("Substring filter") },
    annotations: { readOnlyHint: true },
  }, safe(async ({ filter }) => {
    const ps = listProjects().filter((p) => !filter || p.name.toLowerCase().includes(filter.toLowerCase()));
    return text(ps.map((p) => `${p.name}  (${p.path})`).join("\n") || "No projects found.");
  }));

  server.registerTool("list_sessions", {
    description: "Show Claude Code / Codex sessions running on the Mac and what each is doing " +
      "(working, needs_approval, waiting_input, exited). Use this first when the user asks about their sessions.",
    inputSchema: { include_exited: z.boolean().optional() },
    annotations: { readOnlyHint: true },
  }, safe(async ({ include_exited }) => {
    const vs = await sessions.list(include_exited);
    if (!vs.length) return text("No sessions running.");
    const waiting = vs.filter((v) => v.status === "needs_approval").length;
    return text((waiting ? `${waiting} session(s) need approval.\n\n` : "") + vs.map((v) => describe(v)).join("\n\n"));
  }));

  server.registerTool("start_session", {
    description: "Start a new Claude Code or Codex session in a project, inside tmux. It runs headless unless show_window is true. " +
      "Project can be a spoken name like 'my app'.",
    inputSchema: {
      agent: z.enum(["claude", "codex"]),
      project: z.string().describe("Project folder name (fuzzy) or absolute path"),
      prompt: z.string().optional().describe("First task to give the agent"),
      model: z.string().optional(),
      label: z.string().optional().describe("Short nickname to refer to this session by voice"),
      show_window: z.boolean().optional().describe("Also open a Ghostty window on the Mac (default false; use show_session later to open one)"),
      skip_permissions: z.boolean().optional().describe("Run without approval prompts. Only if the user explicitly asks."),
    },
  }, safe(async (a) => {
    const cwd = resolveProject(a.project);
    const meta = await sessions.start({ agent: a.agent, cwd, prompt: a.prompt, model: a.model, label: a.label, skipPermissions: a.skip_permissions });
    let win = "";
    if (a.show_window === true) {
      try { await ghostty.showSession(meta.tmux, cwd); win = " Opened in Ghostty."; }
      catch (e) { win = ` (Could not open Ghostty window: ${(e as Error).message.split("\n")[0]})`; }
    }
    return text(`Started ${a.agent} session ${meta.id} in ${meta.project}.${win}` +
      (a.prompt ? " Prompt sent." : " Waiting for a prompt."));
  }));

  server.registerTool("send_prompt", {
    description: "Type a message into a session and press Enter, as if the user typed it in the terminal.",
    inputSchema: {
      session: SESSION, message: z.string(),
      submit: z.boolean().optional().describe("Press Enter (default true)"),
      force: z.boolean().optional().describe("Type even if a dialog/approval prompt is showing"),
    },
  }, safe(async ({ session, message, submit, force }) => {
    const s = await sessions.find(session);
    const v = await sessions.view(s);
    if (v.status === "exited") throw new Error(`Session ${s.id} has exited.`);
    if (v.status === "needs_approval" && !force)
      throw new Error(`Session ${s.id} is showing a dialog, so typing would answer it instead:\n${v.pendingPrompt ?? ""}\n` +
        "Use respond to answer it first (or force=true).");
    if (message.includes("\n")) await tmux.pasteText(s.tmux, message);
    else await tmux.sendText(s.tmux, message);
    if (submit !== false) { await sleep(200); await tmux.sendKeys(s.tmux, "Enter"); sessions.recordInput(s.id, "prompt"); }
    return text(`Sent to ${s.id} (${s.agent} in ${s.project}).`);
  }));

  server.registerTool("respond", {
    description: "Answer a session's approval prompt (e.g. 'Do you want to proceed?'). Check list_sessions/get_summary first " +
      "so you can tell the user what is being approved.",
    inputSchema: {
      session: SESSION,
      answer: z.enum(["approve", "approve_always", "deny"]).optional(),
      keys: z.array(z.string()).optional().describe("Raw tmux keys instead of answer, e.g. ['2'] or ['Down','Enter']"),
    },
  }, safe(async ({ session, answer, keys }) => {
    const s = await sessions.find(session);
    let k = keys;
    let chosen = "";
    if (!k?.length) {
      const want = answer ?? "approve";
      const menu = parseMenu(await tmux.capture(s.tmux));
      if (menu) {
        const idx = pickOption(menu.options, want);
        if (idx < 0) throw new Error(`No "${want}" option on screen. Options: ${menu.options.map((o, i) => `${i + 1}. ${o}`).join(" | ")}. ` +
          "Pass keys to pick one explicitly.");
        k = menuKeys(menu, idx);
        chosen = ` (chose "${menu.options[idx]}")`;
      } else {
        k = approvalKeys(s.agent, want);
      }
    }
    await tmux.sendKeys(s.tmux, ...k);
    sessions.recordInput(s.id, "respond");
    await sleep(1200);
    const v = await sessions.view(s);
    return text(`Sent ${k.join(" ")} to ${s.id}${chosen}. Now: ${v.status.replace("_", " ")}.`);
  }));

  server.registerTool("interrupt", {
    description: "Interrupt what a session is doing (Escape). Use hard=true to send Ctrl-C.",
    inputSchema: { session: SESSION, hard: z.boolean().optional() },
  }, safe(async ({ session, hard }) => {
    const s = await sessions.find(session);
    await tmux.sendKeys(s.tmux, hard ? "C-c" : "Escape");
    return text(`Interrupted ${s.id}.`);
  }));

  server.registerTool("read_output", {
    description: "Read a session's terminal screen (mode=screen) or its recent assistant replies (mode=transcript).",
    inputSchema: {
      session: SESSION,
      mode: z.enum(["screen", "transcript"]).optional(),
      lines: z.number().int().min(10).max(2000).optional().describe("Screen lines incl. scrollback (default 60)"),
      messages: z.number().int().min(1).max(20).optional().describe("Transcript messages (default 3)"),
    },
    annotations: { readOnlyHint: true },
  }, safe(async ({ session, mode, lines, messages }) => {
    const s = await sessions.find(session);
    if (mode === "transcript") {
      const v = await sessions.view(s);
      const msgs = sessions.transcript(v, messages ?? 3);
      return text(msgs.length ? msgs.join("\n\n---\n\n") : "No assistant messages recorded yet.");
    }
    const n = lines ?? 60;
    const out = stripAnsi(await tmux.capture(s.tmux, n)).split("\n").slice(-n).join("\n");
    return text(out || "(empty screen)");
  }));

  server.registerTool("get_summary", {
    description: "Short spoken-friendly digest of one session: status, pending question, and its last reply.",
    inputSchema: { session: SESSION },
    annotations: { readOnlyHint: true },
  }, safe(async ({ session }) => text(describe(await sessions.view(await sessions.find(session)), true))));

  server.registerTool("wait_for_change", {
    description: "Wait (up to timeout_seconds, max 55) until a session needs attention: it finishes its turn, asks for approval, " +
      "or exits. Use for 'tell me when it's done'; call again if it reports no change. With no session, watches all sessions.",
    inputSchema: { session: SESSION.optional(), timeout_seconds: z.number().min(5).max(55).optional() },
    annotations: { readOnlyHint: true },
  }, safe(async ({ session, timeout_seconds }) => {
    const deadline = Date.now() + (timeout_seconds ?? 50) * 1000;
    const metas: sessions.SessionMeta[] = session ? [await sessions.find(session)] : await sessions.list();
    if (!metas.length) return text("No sessions to watch.");
    // Remember each session's state; report when one *settles* into something the user should hear about.
    // A turn is outstanding when the latest input we (or the user) sent is newer than the latest turn-complete hook.
    // Report when: a session needs approval or exits; an outstanding turn completes and the screen is idle;
    // or (fallback if hooks didn't fire) it sits idle for 6s after having been seen working.
    const outstanding = (id: string) => { const t = sessions.turnState(id); return t.lastInput > t.lastStop; };
    const prev = new Map<string, { status: string; sawWorking: boolean; idleSince?: number }>();
    for (const m of metas) {
      const v = await sessions.view(m);
      // Single-session wait on an agent that's already done: say so right away instead of blocking.
      if (session && v.status === "waiting_input" && !outstanding(m.id)) return text(`Already finished: ${describe(v, true)}`);
      if (session && v.status === "needs_approval") return text(`Needs approval: ${describe(v, true)}`);
      prev.set(m.id, { status: v.status, sawWorking: v.status === "working" });
    }
    while (Date.now() < deadline) {
      await sleep(1500);
      for (const m of metas) {
        const v = await sessions.view(m);
        const p = prev.get(m.id)!;
        if (v.status !== p.status && (v.status === "needs_approval" || v.status === "exited"))
          return text(`${v.status === "exited" ? "Exited" : "Needs approval"}: ${describe(v, true)}`);
        if (v.status === "working") { p.sawWorking = true; p.idleSince = undefined; }
        if (v.status === "waiting_input") {
          p.idleSince ??= Date.now();
          if ((p.sawWorking || p.status !== "waiting_input") && !outstanding(m.id) && sessions.turnState(m.id).lastStop > 0)
            return text(`Finished: ${describe(v, true)}`);
          if (p.sawWorking && Date.now() - p.idleSince > 6000) return text(`Idle: ${describe(v, true)}`);
        }
        p.status = v.status;
      }
    }
    const vs = await Promise.all(metas.map((m) => sessions.view(m)));
    return text(`No change yet.\n${vs.map((v) => describe(v)).join("\n")}`);
  }));

  server.registerTool("show_session", {
    description: "Open or focus the Ghostty window for a session on the Mac.",
    inputSchema: { session: SESSION },
  }, safe(async ({ session }) => {
    const s = await sessions.find(session);
    return text(`${await ghostty.showSession(s.tmux, s.cwd) === "opened" ? "Opened" : "Focused"} ${s.id} in Ghostty.`);
  }));

  server.registerTool("close_window", {
    description: "Close a session's Ghostty window. The session keeps running in the background.",
    inputSchema: { session: SESSION },
  }, safe(async ({ session }) => {
    const s = await sessions.find(session);
    return text((await ghostty.closeWindow(s.tmux)) ? `Closed window for ${s.id}; it keeps running.` : `No open window for ${s.id}.`);
  }));

  server.registerTool("kill_session", {
    description: "Permanently end a session (kills the agent process). Confirm with the user before calling.",
    inputSchema: { session: SESSION },
    annotations: { destructiveHint: true },
  }, safe(async ({ session }) => {
    const s = await sessions.find(session);
    await ghostty.closeWindow(s.tmux).catch(() => false);
    await sessions.kill(s);
    return text(`Killed ${s.id} (${s.agent} in ${s.project}).`);
  }));

  server.registerResource("session-screen", new ResourceTemplate("session://{id}/screen", {
    list: async () => ({
      resources: (await sessions.list()).map((v) => ({ uri: `session://${v.id}/screen`, name: `${v.agent} ${v.project} (${v.id})`, mimeType: "text/plain" })),
    }),
  }), { description: "Current terminal screen of a session", mimeType: "text/plain" }, async (uri, { id }) => {
    const s = await sessions.find(String(id));
    return { contents: [{ uri: uri.href, mimeType: "text/plain", text: stripAnsi(await tmux.capture(s.tmux, 200)) }] };
  });

}

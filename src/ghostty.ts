import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { config, STATE_DIR } from "./config.js";

const run = promisify(execFile);
const q = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
const WINDOWS = path.join(STATE_DIR, "windows.json");

async function osa(script: string): Promise<string> {
  const { stdout } = await run("osascript", ["-e", script], { timeout: 15000 });
  return stdout.trim();
}
const loadWins = (): Record<string, string> => { try { return JSON.parse(fs.readFileSync(WINDOWS, "utf8")); } catch { return {}; } };
const saveWins = (w: Record<string, string>) => fs.writeFileSync(WINDOWS, JSON.stringify(w, null, 2));

/** Ghostty terminal showing this tmux session: by remembered id, else by window title (tmux sets it). */
async function findTerminalId(sessionName: string): Promise<string | null> {
  const remembered = loadWins()[sessionName];
  const out = await osa(`
    tell application "Ghostty"
      set ids to id of every terminal
      if ${q(remembered ?? "")} is not "" and ids contains ${q(remembered ?? "")} then return ${q(remembered ?? "")}
      repeat with t in terminals
        if name of t starts with ${q(sessionName + " ")} or name of t is ${q(sessionName)} then return id of t
      end repeat
      return ""
    end tell`).catch(() => "");
  return out || null;
}

/** Open (or focus) a Ghostty window attached to the tmux session. */
export async function showSession(sessionName: string, cwd: string): Promise<"focused" | "opened"> {
  const existing = await findTerminalId(sessionName);
  if (existing) {
    await osa(`tell application "Ghostty"
      activate
      focus (first terminal whose id is ${q(existing)})
    end tell`);
    return "focused";
  }
  // Title the client window "<session> <pane title>" so it is recognisable and findable.
  const t = `=${sessionName}:`;
  await run(config.tmuxBin, ["set-option", "-t", t, "set-titles", "on", ";", "set-option", "-t", t, "set-titles-string", `${sessionName} #{pane_title}`]);
  const id = await osa(`
    tell application "Ghostty"
      activate
      set cfg to new surface configuration
      set command of cfg to ${q(`${config.tmuxBin} attach-session -t ${t}`)}
      set initial working directory of cfg to ${q(cwd)}
      set w to new window with configuration cfg
      return id of terminal 1 of tab 1 of w
    end tell`);
  const wins = loadWins(); wins[sessionName] = id; saveWins(wins);
  return "opened";
}

/** Close the Ghostty window/terminal for a session (the tmux session keeps running). */
export async function closeWindow(sessionName: string): Promise<boolean> {
  const id = await findTerminalId(sessionName);
  const wins = loadWins(); delete wins[sessionName]; saveWins(wins);
  if (!id) return false;
  await osa(`tell application "Ghostty" to close (first terminal whose id is ${q(id)})`);
  return true;
}

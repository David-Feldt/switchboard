export type Status = "starting" | "working" | "needs_approval" | "waiting_input" | "exited";

const APPROVAL = [
  /Do you want to (proceed|make this edit|create|overwrite|run|allow)/i,
  /Would you like to (run|make|apply|allow)/i,
  /\bAllow (this|command|edit)\b.*\?/i,
  /Yes, and don't ask again/i,
  /Approve\b.*\?/i,
  /\(y\/n\)|\[y\/N\]|\[Y\/n\]/,
  /Is this a project you created or one you trust/i,
  /Do you trust the files in this folder/i,
  /Enter to confirm · Esc to (cancel|exit)/i,
  /Trust this folder\?/i,
  /enter (continue|to (submit|confirm)) · esc/i,
];
const WORKING = [/esc to interrupt/i, /ctrl\+c to interrupt/i, /\bWorking\s*\(/i];

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*(\x07|\x1b\\)/g;
export const stripAnsi = (s: string) => s.replace(ANSI, "");
/** ANSI-free screen lines with trailing blank rows removed (dialogs are often far above the bottom row). */
const screenLines = (screen: string) => stripAnsi(screen).replace(/\s+$/, "").split("\n");

/** Classify an agent TUI from the tail of its screen. Hook events refine this elsewhere. */
export function classifyPane(screen: string): Exclude<Status, "starting" | "exited"> {
  const tail = screenLines(screen).slice(-30).join("\n");
  if (APPROVAL.some((r) => r.test(tail))) return "needs_approval";
  if (WORKING.some((r) => r.test(tail))) return "working";
  return "waiting_input";
}

/** Pull the visible question/approval block for read-aloud. */
export function extractPrompt(screen: string): string | undefined {
  const lines = screenLines(screen);
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 40); i--) {
    if (APPROVAL.some((r) => r.test(lines[i]))) {
      return lines.slice(Math.max(0, i - 8), Math.min(lines.length, i + 6))
        .map((l) => l.replace(/[│╭╮╰╯─]/g, "").trimEnd()).filter((l) => l.trim()).join("\n");
    }
  }
  return undefined;
}

export type Answer = "approve" | "approve_always" | "deny";
export interface Menu { options: string[]; selected: number }

const SEL = /^\s*[❯›▶➤]\s*(.*)$/;
const ITEM = /^\s*(?:[❯›▶➤]\s*)?(?:\d+[.)]\s+)?(.*\S)\s*$/;

/** Parse the selection menu (❯ marks the highlighted option) nearest the bottom of the screen. */
export function parseMenu(screen: string): Menu | undefined {
  const lines = screenLines(screen).map((l) => l.replace(/[│╭╮╰╯]/g, ""));
  let sel = -1;
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 40); i--) if (SEL.test(lines[i])) { sel = i; break; }
  if (sel < 0) return undefined;
  const isItem = (l: string) => l.trim() !== "" && !/^[\s─━-]+$/.test(l) && /^\s*(?:[❯›▶➤]\s*)?\d+[.)]\s|^\s{1,6}\S/.test(l) &&
    !/(Enter to|Esc to|to cancel|to confirm)/i.test(l);
  let start = sel, end = sel;
  while (start > 0 && isItem(lines[start - 1])) start--;
  while (end < lines.length - 1 && isItem(lines[end + 1])) end++;
  const block = lines.slice(start, end + 1);
  const numbered = block.some((l) => /^\s*(?:[❯›▶➤]\s*)?\d+[.)]\s/.test(l));
  // With numbered menus, unnumbered lines are wrapped descriptions; fold them away.
  const options: string[] = []; let selected = -1;
  block.forEach((l, i) => {
    const isNum = /^\s*(?:[❯›▶➤]\s*)?\d+[.)]\s/.test(l);
    if (numbered && !isNum) return;
    if (start + i === sel) selected = options.length;
    options.push(l.match(ITEM)![1].replace(/\s*\([a-z]\)\s*$/i, ""));
  });
  return options.length >= 2 && selected >= 0 ? { options, selected } : undefined;
}

const ALWAYS = /don'?t ask|always|for this session|for (the rest|all)|remember/i;
/** Index of the option that matches the requested answer, or -1. */
export function pickOption(options: string[], answer: Answer): number {
  const yes = (o: string) => /^(yes|allow|approve|proceed|accept|trust|continue|run)/i.test(o);
  const no = (o: string) => /^(no\b|deny|reject|decline|cancel|don'?t)/i.test(o);
  if (answer === "approve_always") return options.findIndex((o) => yes(o) && ALWAYS.test(o));
  if (answer === "approve") {
    const i = options.findIndex((o) => yes(o) && !ALWAYS.test(o));
    return i >= 0 ? i : options.findIndex(yes);
  }
  return options.findIndex(no);
}

/** tmux keys to move from the highlighted option to the target and confirm. */
export function menuKeys(menu: Menu, target: number): string[] {
  const d = target - menu.selected;
  return [...Array(Math.abs(d)).fill(d > 0 ? "Down" : "Up"), "Enter"];
}

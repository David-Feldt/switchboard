import { describe, it, expect } from "vitest";
import { toRexKey, screenTail, terminalBlocks, foregroundOf } from "../src/rex.js";

describe("toRexKey", () => {
  it("maps the tmux-style names agents and menus use", () => {
    expect(["Enter", "Escape", "Up", "Down", "Tab", "BSpace"].map(toRexKey))
      .toEqual(["enter", "escape", "up", "down", "tab", "backspace"]);
    expect(toRexKey("C-c")).toBe("ctrl+c");
    expect(toRexKey("M-Enter")).toBe("alt+enter");
  });
  it("passes digits, lowercase letters and Rex names through", () => {
    expect(["1", "y", "a", "ctrl+c", "shift+tab"].map(toRexKey)).toEqual(["1", "y", "a", "ctrl+c", "shift+tab"]);
  });
  it("keeps uppercase letters uppercase", () => {
    expect(toRexKey("G")).toBe("shift+g");
  });
});

describe("screenTail", () => {
  const cap = Array.from({ length: 80 }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
  it("keeps only the last screenful", () => {
    const s = screenTail(cap, 50).split("\n");
    expect(s).toHaveLength(50);
    expect(s[0]).toBe("line 31");
    expect(s.at(-1)).toBe("line 80");
  });
  it("adds requested scrollback", () => {
    expect(screenTail(cap, 50, 10).split("\n")[0]).toBe("line 21");
  });
  it("returns everything when output is shorter than the screen, without trailing blanks", () => {
    expect(screenTail("a\nb  \n\n", 50)).toBe("a\nb");
  });
});

describe("terminalBlocks", () => {
  it("collects terminal blocks from every window and layer, skipping other block kinds", () => {
    const inspect = { windows: [
      { layers: [{ blocks: [{ block_id: "block:a", flavor: "com.superlogical.terminal.shell" }] }] },
      { layers: [{ blocks: [
        { block_id: "block:b", flavor: "com.superlogical.terminal.shell" },
        { block_id: "block:c", flavor: "com.superlogical.browser" },
      ] }], layout: { block_id: "block:b" } },
    ] };
    expect(terminalBlocks(inspect)).toEqual(["block:a", "block:b"]);
  });
});

describe("foregroundOf", () => {
  const proc = (fg: object, last_exit: unknown = null) => ({ last_exit, foreground: fg });
  it("recognises Claude Code even when the binary is named after its version", () => {
    expect(foregroundOf(proc({ pid: 7, name: "2.1.337", argv0: "claude", invoked_path: "/Users/x/.local/bin/claude", cwd: "/p" })))
      .toEqual({ pid: 7, agent: "claude", cwd: "/p" });
  });
  it("recognises codex by path", () => {
    expect(foregroundOf(proc({ pid: 8, name: "codex", path: "/opt/homebrew/bin/codex" }))?.agent).toBe("codex");
  });
  it("reports no agent for a plain shell", () => {
    expect(foregroundOf(proc({ pid: 9, name: "zsh", argv0: "-zsh" }))?.agent).toBeUndefined();
  });
  it("treats an exited terminal as having no foreground", () => {
    expect(foregroundOf(proc({ pid: 9, name: "claude" }, { exit_code: 0 }))).toBeUndefined();
  });
});

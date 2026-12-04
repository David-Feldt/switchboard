import { describe, it, expect } from "vitest";
import { toRexKey, screenTail } from "../src/rex.js";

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

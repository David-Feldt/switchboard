import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { classifyPane, parseMenu, pickOption, menuKeys, extractPrompt } from "../src/status.js";

const fx = (n: string) => fs.readFileSync(new URL(`./fixture-${n}.txt`, import.meta.url), "utf8");

describe("classifyPane", () => {
  it.each([
    ["claude-trust", "needs_approval"],
    ["claude-permission", "needs_approval"],
    ["claude-idle", "waiting_input"],
    ["codex-trust", "needs_approval"],
    ["codex-update", "needs_approval"],
    ["codex-idle", "waiting_input"],
  ])("%s → %s", (name, want) => expect(classifyPane(fx(name))).toBe(want));

  it("detects working", () => expect(classifyPane("✻ Thinking… (12s · esc to interrupt)")).toBe("working"));
});

describe("menus", () => {
  it("claude trust: approve moves off the 'No, exit' default", () => {
    const m = parseMenu(fx("claude-trust"))!;
    expect(m.options).toEqual(["No, exit", "Yes, I trust this folder"]);
    expect(m.selected).toBe(0);
    expect(menuKeys(m, pickOption(m.options, "approve"))).toEqual(["Down", "Enter"]);
    expect(pickOption(m.options, "deny")).toBe(0);
  });

  it("claude permission: approve / always / deny", () => {
    const m = parseMenu(fx("claude-permission"))!;
    expect(m.options).toHaveLength(3);
    expect(pickOption(m.options, "approve")).toBe(0);
    expect(pickOption(m.options, "approve_always")).toBe(1);
    expect(pickOption(m.options, "deny")).toBe(2);
    expect(menuKeys(m, 2)).toEqual(["Down", "Down", "Enter"]);
    expect(extractPrompt(fx("claude-permission"))).toContain("rm -rf build");
  });

  it("codex trust", () => {
    const m = parseMenu(fx("codex-trust"))!;
    expect(m.options[0]).toBe("Trust and continue");
    expect(pickOption(m.options, "approve")).toBe(0);
  });

  it("codex update dialog has no approve option, so respond refuses to guess", () => {
    const m = parseMenu(fx("codex-update"))!;
    expect(m.options).toHaveLength(3);
    expect(pickOption(m.options, "approve")).toBe(-1);
  });

  it("idle prompts are not menus", () => {
    expect(parseMenu(fx("claude-idle"))).toBeUndefined();
    expect(parseMenu(fx("codex-idle"))).toBeUndefined();
  });
});

import { describe, it, expect, beforeAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "sb-roots-"));
for (const d of ["my.app", "app", "worktrees/feature-x", "worktrees/bugfix-x", "parts-fetcher", "parts"])
  fs.mkdirSync(path.join(root, "bp", d), { recursive: true });
fs.mkdirSync(path.join(root, "outside", "x"), { recursive: true });
process.env.SB_PROJECT_ROOTS = path.join(root, "bp");

let resolveProject: (s: string) => string;
beforeAll(async () => { ({ resolveProject } = await import("../src/projects.js")); });
const bp = (...p: string[]) => fs.realpathSync(path.join(root, "bp", ...p));

describe("resolveProject", () => {
  it("resolves existing paths directly", () => expect(resolveProject(path.join(root, "bp/worktrees/feature-x"))).toBe(bp("worktrees/feature-x")));
  it("never fuzzy-matches a missing path (a short folder name inside the path must not match)", () => {
    expect(() => resolveProject(path.join(root, "bp/my.app/worktrees/feature-x")))
      .toThrow(/does not exist\. Did you mean: .*worktrees\/feature-x/);
  });
  it("rejects paths outside roots", () => expect(() => resolveProject(path.join(root, "outside/x"))).toThrow(/outside the allowed/));
  it("matches spoken names", () => expect(resolveProject("my app")).toBe(bp("my.app")));
  it("prefers exact over partial", () => expect(resolveProject("parts")).toBe(bp("parts")));
  it("finds nested folders by name", () => expect(resolveProject("feature x")).toBe(bp("worktrees/feature-x")));
  it("reports ambiguity", () => expect(() => resolveProject("x")).toThrow(/several folders/));
});

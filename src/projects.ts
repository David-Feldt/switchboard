import fs from "node:fs";
import path from "node:path";
import { config, expandHome } from "./config.js";

export function listProjects(): { name: string; path: string }[] {
  const seen = new Map<string, { name: string; path: string }>();
  for (const root of config.projectRoots) {
    // A root is a project too (e.g. "work" → ~/work), not just a container of them.
    if (fs.existsSync(root) && !seen.has(root)) seen.set(root, { name: path.basename(root), path: root });
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith(".") || e.name === "node_modules") continue;
      const p = path.join(root, e.name);
      if (!seen.has(p)) seen.set(p, { name: e.name, path: p });
    }
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const SKIP = new Set(["node_modules", ".git", "dist", "build", "target", "vendor", "__pycache__"]);

/** Folders two levels down (e.g. ~/work/worktrees/feature-x), found only when a top-level name doesn't match. */
function nestedProjects(): { name: string; path: string }[] {
  const out: { name: string; path: string }[] = [];
  for (const top of listProjects()) {
    if (config.projectRoots.includes(top.path)) continue; // roots' children are already top-level projects
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(top.path, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (e.isDirectory() && !e.name.startsWith(".") && !SKIP.has(e.name)) out.push({ name: e.name, path: path.join(top.path, e.name) });
    }
  }
  return out;
}

export function isUnderRoots(p: string): boolean {
  const real = fs.realpathSync(p);
  return config.projectRoots.some((r) => {
    try { const rr = fs.realpathSync(r); return real === rr || real.startsWith(rr + path.sep); } catch { return false; }
  });
}

const home = (p: string) => p.replace(process.env.HOME ?? "\0", "~");

/** Match a spoken name against folder names: exact first, then names containing what was said. */
function matchName(want: string, pool: { name: string; path: string }[]) {
  const exact = pool.filter((p) => norm(p.name) === want);
  if (exact.length) return exact;
  return pool.filter((p) => norm(p.name).includes(want));
}

/**
 * Resolve a spoken/fuzzy project name ("my app", "feature x") or a path to a directory
 * under the allowed roots. Paths are never fuzzy-matched; a missing path gets "did you mean".
 */
export function resolveProject(input: string): string {
  const raw = input.trim();
  if (/^[~/]/.test(raw) || raw.includes("/")) {
    const p = path.resolve(expandHome(raw));
    if (fs.existsSync(p) && fs.statSync(p).isDirectory()) {
      if (!isUnderRoots(p)) throw new Error(`${home(p)} is outside the allowed folders: ${config.projectRoots.map(home).join(", ")}`);
      return fs.realpathSync(p);
    }
    const base = norm(path.basename(p));
    const guesses = [...listProjects(), ...nestedProjects()].filter((c) => norm(c.name) === base);
    throw new Error(`Folder ${home(p)} does not exist.` +
      (guesses.length ? ` Did you mean: ${guesses.map((g) => home(g.path)).join(", ")}?` : " Use list_projects to see options."));
  }

  const want = norm(raw);
  if (!want) throw new Error("Empty project name.");
  for (const pool of [listProjects(), nestedProjects()]) {
    const hits = matchName(want, pool);
    if (hits.length === 1) return fs.realpathSync(hits[0].path);
    if (hits.length > 1) {
      const exact = hits.filter((h) => norm(h.name) === want);
      throw new Error(`"${raw}" matches several folders: ${hits.slice(0, 8).map((h) => home(h.path)).join(", ")}` +
        (exact.length > 1 ? ". Say the full path." : ". Be more specific."));
    }
  }
  throw new Error(`No project matching "${raw}". Use list_projects to see options.`);
}

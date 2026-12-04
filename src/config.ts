import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const HOME = os.homedir();
export const expandHome = (p: string) => (p.startsWith("~") ? path.join(HOME, p.slice(1)) : p);
/** SB_STATE_DIR lets a second instance (e.g. a test build) keep its own registry, events and OAuth state. */
export const STATE_DIR = expandHome(process.env.SB_STATE_DIR || path.join(HOME, ".switchboard"));
fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });

/** Minimal .env loader (no dependency). Real env vars win. */
function loadDotEnv() {
  const candidates = [path.join(process.cwd(), ".env"), path.join(STATE_DIR, ".env"),
    path.join(path.dirname(new URL(import.meta.url).pathname), "..", ".env")];
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
    break;
  }
}
loadDotEnv();

export const config = {
  port: Number(process.env.SB_PORT ?? 8787),
  publicUrl: process.env.SB_PUBLIC_URL ?? "",
  passphrase: process.env.SB_PASSPHRASE ?? "",
  projectRoots: (process.env.SB_PROJECT_ROOTS ?? "~/Projects")
    .split(",").map((s) => s.trim()).filter(Boolean).map(expandHome),
  allowSkipPermissions: /^(1|true|yes)$/i.test(process.env.SB_ALLOW_SKIP_PERMISSIONS ?? ""),
  rexBin: process.env.SB_REX ?? "/usr/local/bin/rex",
  rexClient: process.env.SB_REX_CLIENT ?? "",
  claudeBin: process.env.SB_CLAUDE ?? "claude",
  codexBin: process.env.SB_CODEX ?? "codex",
};

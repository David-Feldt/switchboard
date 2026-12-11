import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/rex.js", async (original) => ({
  ...await original<typeof import("../src/rex.js")>(),
  hasSession: vi.fn(), paneInfo: vi.fn(), capture: vi.fn(), listSessions: vi.fn(),
}));
vi.mock("node:fs", () => ({ default: {
  mkdirSync: vi.fn(), existsSync: () => false, writeFileSync: vi.fn(),
  readFileSync: (file: string) => {
    if (!file.endsWith("sessions.json")) throw new Error("No events");
    return JSON.stringify({ stale: meta("stale"), healthy: meta("healthy") });
  },
} }));

import * as rex from "../src/rex.js";
import { list, view, type SessionMeta } from "../src/sessions.js";

function meta(id: string): SessionMeta {
  return { id, rex: { session: "session:parent", block: `block:${id}` }, agent: "codex",
    cwd: "/tmp", project: "test", createdAt: Date.now() };
}
const missing = () => Object.assign(new Error("Rex command failed"), {
  stderr: 'Error: block target "block:stale" not found\n',
});

beforeEach(() => {
  vi.mocked(rex.hasSession).mockResolvedValue(true);
  vi.mocked(rex.paneInfo).mockResolvedValue({ dead: false, command: "codex" });
  vi.mocked(rex.capture).mockResolvedValue("Ready");
  vi.mocked(rex.listSessions).mockResolvedValue([]);
});

describe("vanished Rex panes", () => {
  it("lists healthy sessions when a saved pane is gone but its parent still exists", async () => {
    vi.mocked(rex.paneInfo).mockImplementation(async (target) => {
      if (target.block === "block:stale") throw missing();
      return { dead: false, command: "codex" };
    });
    expect((await list()).map(s => s.id)).toEqual(["healthy"]);
    expect((await list(true)).find(s => s.id === "stale")?.status).toBe("exited");
  });
  it("handles a pane closing between process inspection and capture", async () => {
    vi.mocked(rex.capture).mockRejectedValueOnce(missing());
    expect((await view(meta("stale"))).status).toBe("exited");
  });
  it("does not hide connection or permission errors", async () => {
    const error = Object.assign(new Error("Connection failed"), { stderr: "Error: permission denied" });
    vi.mocked(rex.paneInfo).mockRejectedValueOnce(error);
    await expect(view(meta("healthy"))).rejects.toThrow("Connection failed");
  });
});

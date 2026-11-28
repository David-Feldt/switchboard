#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/sdk/server/auth/router.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import type { Request, Response } from "express";
import { registerTools } from "./tools.js";
import { SingleUserProvider } from "./auth.js";
import { config } from "./config.js";

const INSTRUCTIONS = `Controls Claude Code and Codex sessions running in tmux/Ghostty on the user's Mac.
Typical flow: list_sessions to see what's running; start_session to launch one; send_prompt to give it work;
when a session is 'needs approval', tell the user what it wants (get_summary) and only call respond after they agree;
wait_for_change to report when work finishes. Keep spoken replies short: say session ids, status, and the gist.`;

function buildServer() {
  const server = new McpServer({ name: "switchboard", version: "0.1.0" }, { instructions: INSTRUCTIONS });
  registerTools(server);
  return server;
}

async function main() {
  if (process.argv.includes("--stdio")) {
    await buildServer().connect(new StdioServerTransport());
    return;
  }

  if (!config.publicUrl) throw new Error("SB_PUBLIC_URL is required for HTTP mode (or run with --stdio)");
  if (config.passphrase.length < 12) throw new Error("SB_PASSPHRASE must be at least 12 characters");

  const publicUrl = new URL(config.publicUrl);
  const mcpUrl = new URL("/mcp", publicUrl);
  const app = createMcpExpressApp({ host: "127.0.0.1", allowedHosts: [publicUrl.hostname, "127.0.0.1", "localhost"] });
  app.set("trust proxy", "loopback"); // cloudflared connects from localhost

  const provider = new SingleUserProvider();
  app.use(mcpAuthRouter({ provider, issuerUrl: publicUrl, resourceServerUrl: mcpUrl, resourceName: "switchboard" }));
  app.use(provider.consentHandler());

  const auth = requireBearerAuth({ verifier: provider, resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl) });

  // Stateless Streamable HTTP: a fresh server+transport per request; all state lives in tmux + ~/.switchboard.
  app.post("/mcp", auth, async (req: Request, res: Response) => {
    const server = buildServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => { transport.close(); server.close(); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      console.error("mcp error", e);
      if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null });
    }
  });
  const notAllowed = (_req: Request, res: Response) =>
    res.status(405).set("Allow", "POST").json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null });
  app.get("/mcp", auth, notAllowed);
  app.delete("/mcp", auth, notAllowed);
  app.get("/healthz", (_req, res) => { res.send("ok"); });

  app.listen(config.port, "127.0.0.1", () => {
    console.error(`switchboard listening on http://127.0.0.1:${config.port}  (public: ${mcpUrl.href})`);
  });
}

main().catch((e) => { console.error(e); process.exit(1); });

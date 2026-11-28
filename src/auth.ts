/**
 * Single-user OAuth 2.1 authorization server for the MCP endpoint.
 * - Dynamic client registration (claude.ai registers itself)
 * - PKCE (validated by the SDK)
 * - Consent page gated by SB_PASSPHRASE
 * - Tokens stored as SHA-256 hashes in ~/.switchboard/oauth.json (delete file to revoke everything)
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { Request, Response, RequestHandler } from "express";
import express from "express";
import type { OAuthServerProvider, AuthorizationParams } from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import type { OAuthClientInformationFull, OAuthTokens, OAuthTokenRevocationRequest } from "@modelcontextprotocol/sdk/shared/auth.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { InvalidGrantError, InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import { STATE_DIR, config } from "./config.js";

const FILE = path.join(STATE_DIR, "oauth.json");
const ACCESS_TTL = 3600;              // 1h
const REFRESH_TTL = 7 * 24 * 3600;    // 7d: a stolen token dies within a week
const CODE_TTL = 300_000;             // 5 min

interface TokenRec { clientId: string; scopes: string[]; expiresAt: number; resource?: string; kind: "access" | "refresh" }
interface Store { clients: Record<string, OAuthClientInformationFull>; tokens: Record<string, TokenRec> }

const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const rand = () => crypto.randomBytes(32).toString("base64url");
const now = () => Math.floor(Date.now() / 1000);

function load(): Store {
  try { return JSON.parse(fs.readFileSync(FILE, "utf8")); } catch { return { clients: {}, tokens: {} }; }
}
function persist(s: Store) {
  for (const [k, t] of Object.entries(s.tokens)) if (t.expiresAt < now()) delete s.tokens[k];
  fs.writeFileSync(FILE, JSON.stringify(s, null, 2), { mode: 0o600 });
}

interface PendingCode { clientId: string; challenge: string; redirectUri: string; scopes: string[]; resource?: string; at: number }

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export class SingleUserProvider implements OAuthServerProvider {
  private store = load();
  private codes = new Map<string, PendingCode>();
  private failures = { count: 0, until: 0 };

  get clientsStore(): OAuthRegisteredClientsStore {
    return {
      getClient: (id) => this.store.clients[id],
      registerClient: (c) => {
        const full = { ...c, client_id: crypto.randomUUID(), client_id_issued_at: now() } as OAuthClientInformationFull;
        this.store.clients[full.client_id] = full; persist(this.store);
        return full;
      },
    };
  }

  /** Render the consent form; POST /consent finishes the flow. */
  async authorize(client: OAuthClientInformationFull, p: AuthorizationParams, res: Response) {
    const hidden = {
      client_id: client.client_id, redirect_uri: p.redirectUri, state: p.state ?? "",
      code_challenge: p.codeChallenge, scope: (p.scopes ?? []).join(" "), resource: p.resource?.href ?? "",
    };
    res.type("html").send(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>switchboard</title><style>body{font:16px system-ui;max-width:420px;margin:12vh auto;padding:0 20px;color-scheme:light dark}
input,button{font:inherit;width:100%;padding:12px;margin-top:10px;box-sizing:border-box;border-radius:8px}</style></head><body>
<h2>Connect switchboard</h2>
<p><b>${esc(client.client_name ?? "An app")}</b> wants to control terminal sessions on this Mac.</p>
<form method="post" action="/consent">
${Object.entries(hidden).map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`).join("\n")}
<input type="password" name="passphrase" placeholder="Passphrase" autofocus required>
<button type="submit">Allow</button></form></body></html>`);
  }

  consentHandler(): RequestHandler {
    const r = express.Router();
    r.post("/consent", express.urlencoded({ extended: false }), (req: Request, res: Response) => {
      const b = req.body as Record<string, string>;
      const client = this.store.clients[b.client_id];
      if (!client || !client.redirect_uris.map(String).includes(b.redirect_uri)) {
        res.status(400).send("Unknown client or redirect URI"); return;
      }
      if (Date.now() < this.failures.until) { res.status(429).send("Too many attempts; wait a minute."); return; }
      const ok = config.passphrase.length >= 8 && b.passphrase?.length === config.passphrase.length &&
        crypto.timingSafeEqual(Buffer.from(b.passphrase), Buffer.from(config.passphrase));
      const target = new URL(b.redirect_uri);
      if (b.state) target.searchParams.set("state", b.state);
      if (!ok) {
        if (++this.failures.count >= 5) this.failures = { count: 0, until: Date.now() + 60_000 };
        res.status(401).send("Wrong passphrase. Go back and try again."); return;
      }
      this.failures.count = 0;
      const code = rand();
      this.codes.set(code, {
        clientId: client.client_id, challenge: b.code_challenge, redirectUri: b.redirect_uri,
        scopes: b.scope ? b.scope.split(" ") : [], resource: b.resource || undefined, at: Date.now(),
      });
      target.searchParams.set("code", code);
      res.redirect(302, target.href);
    });
    return r;
  }

  private pending(client: OAuthClientInformationFull, code: string): PendingCode {
    const c = this.codes.get(code);
    if (!c || c.clientId !== client.client_id || Date.now() - c.at > CODE_TTL) throw new InvalidGrantError("Invalid authorization code");
    return c;
  }

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, code: string) {
    return this.pending(client, code).challenge;
  }

  private issue(clientId: string, scopes: string[], resource?: string): OAuthTokens {
    const access = rand(), refresh = rand();
    this.store.tokens[sha(access)] = { clientId, scopes, resource, kind: "access", expiresAt: now() + ACCESS_TTL };
    this.store.tokens[sha(refresh)] = { clientId, scopes, resource, kind: "refresh", expiresAt: now() + REFRESH_TTL };
    persist(this.store);
    return { access_token: access, token_type: "bearer", expires_in: ACCESS_TTL, refresh_token: refresh, scope: scopes.join(" ") };
  }

  async exchangeAuthorizationCode(client: OAuthClientInformationFull, code: string, _verifier?: string, redirectUri?: string) {
    const c = this.pending(client, code);
    if (redirectUri && redirectUri !== c.redirectUri) throw new InvalidGrantError("redirect_uri mismatch");
    this.codes.delete(code);
    return this.issue(client.client_id, c.scopes, c.resource);
  }

  async exchangeRefreshToken(client: OAuthClientInformationFull, refreshToken: string, scopes?: string[]) {
    const key = sha(refreshToken);
    const t = this.store.tokens[key];
    if (!t || t.kind !== "refresh" || t.clientId !== client.client_id || t.expiresAt < now()) throw new InvalidGrantError("Invalid refresh token");
    delete this.store.tokens[key]; // rotate
    return this.issue(client.client_id, scopes?.length ? scopes : t.scopes, t.resource);
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const t = this.store.tokens[sha(token)];
    if (!t || t.kind !== "access" || t.expiresAt < now()) throw new InvalidTokenError("Invalid or expired token");
    return { token, clientId: t.clientId, scopes: t.scopes, expiresAt: t.expiresAt, resource: t.resource ? new URL(t.resource) : undefined };
  }

  async revokeToken(_client: OAuthClientInformationFull, req: OAuthTokenRevocationRequest) {
    delete this.store.tokens[sha(req.token)]; persist(this.store);
  }
}

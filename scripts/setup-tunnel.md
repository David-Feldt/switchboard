# Cloudflare Tunnel setup

Needs a domain on Cloudflare. Replace `k7q2x9.example.com` with your hostname: a random, meaningless subdomain
keeps it out of scanners looking for names like `mcp.` or `claude.`.

```bash
brew install cloudflared
cloudflared tunnel login                       # browser: pick your zone
cloudflared tunnel create switchboard       # writes ~/.cloudflared/<UUID>.json
cloudflared tunnel route dns switchboard k7q2x9.example.com
```

`~/.cloudflared/config.yml`:

```yaml
tunnel: switchboard
credentials-file: /Users/<you>/.cloudflared/<UUID>.json
ingress:
  - hostname: k7q2x9.example.com
    service: http://127.0.0.1:8787
  - service: http_status:404
```

Then in the project `.env` set `SB_PUBLIC_URL=https://k7q2x9.example.com` and run:

```bash
scripts/install-launchd.sh switchboard
curl https://k7q2x9.example.com/healthz      # -> ok
```

## Optional hardening

- **WAF rule** (Security → WAF → Custom rules): block requests to your hostname whose path starts with
  `/mcp` unless the source IP is in Anthropic's published outbound IP ranges (check the current list in
  the claude.ai connector docs). OAuth pages (`/authorize`, `/consent`) must stay reachable from your phone.
- Don't put Cloudflare Access (login wall) in front of `/mcp`, `/token`, `/register` or `/.well-known/*`:
  claude.ai's servers call those directly and can't pass an Access login.

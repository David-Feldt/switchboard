# switchboard

An MCP server that lets you start, watch and drive **Claude Code** and **Codex** sessions on your Mac from anywhere,
including by voice from the Claude mobile app.

```
Claude app (voice) ─HTTPS─> Cloudflare Tunnel ─> 127.0.0.1:8787  switchboard (MCP, OAuth)
                                                        │
                    tmux session sb-<id>  <── send-keys / capture-pane
                    Ghostty window        <── AppleScript (open / focus / close)
                    hook events           <── claude --settings hooks, codex notify
```

Each agent runs inside its own tmux session (`sb-<id>`). Ghostty just shows it, so sessions keep running when a
window is closed, and the server can read the screen even with no window open.

## Tools

| Tool | What it does |
|---|---|
| `list_sessions` | All sessions with their status: `working`, `needs_approval`, `waiting_input`, `exited` |
| `start_session` | `agent` (claude/codex), `project` (a spoken name like "my app" works), optional `prompt`, `label`, `model` |
| `send_prompt` | Types a message and presses Enter. Refuses while a dialog is showing |
| `respond` | `approve` / `approve_always` / `deny`. Reads the on-screen menu and moves to the matching option |
| `interrupt` | Esc (or Ctrl-C with `hard`) |
| `read_output` | Screen text, or `mode: transcript` for the agent's recent replies |
| `get_summary` | A short summary that reads well aloud |
| `wait_for_change` | Waits up to 55s until a session finishes its turn, asks for approval, or exits |
| `show_session` / `close_window` | Opens or focuses the session's Ghostty window, or closes it without stopping the session |
| `kill_session` | Ends the session |
| `list_projects` | Lists the folders you can start sessions in |

## Requirements

- macOS with [Ghostty](https://ghostty.org) 1.3+ (for its AppleScript support)
- tmux (`brew install tmux`), Node.js 20+
- `claude` (Claude Code) and/or `codex` on your `PATH`
- For remote use: a domain on Cloudflare (free plan) and `cloudflared`

## Setup

```bash
npm install && npm run build
cp .env.example .env        # set SB_PASSPHRASE, SB_PROJECT_ROOTS, SB_PUBLIC_URL
```

### Local (Claude Code on the Mac, no tunnel)

```bash
claude mcp add switchboard -- node "$PWD/dist/server.js" --stdio
```

### Remote (Claude mobile app / claude.ai)

1. Set up the tunnel: [`scripts/setup-tunnel.md`](scripts/setup-tunnel.md)
2. Install the background services: `scripts/install-launchd.sh switchboard`
3. claude.ai → Settings → Connectors → **Add custom connector** → `https://<your-host>/mcp`
4. A consent page opens. Enter your `SB_PASSPHRASE`.
5. Enable the connector in a chat, then use voice mode in the app:
   *"Start a Claude session in my app and have it add a README"*, *"What are my sessions doing?"*,
   *"What does it want to approve? … OK, approve it"*, *"Tell me when it's done."*

The first time a window opens, macOS asks to let `node` (or Terminal) control Ghostty. Click Allow.

## How monitoring works

- **Claude**: each session gets its own `--settings` file with hooks (`SessionStart`, `UserPromptSubmit`,
  `PreToolUse`, `Notification`, `Stop`, `SessionEnd`). The hooks run `dist/hook-relay.js`, which appends to
  `~/.switchboard/events/<id>.jsonl`. Your global `~/.claude/settings.json` is not changed. Replies are read
  from the transcript JSONL that the hooks point to.
- **Codex**: started with `-c notify=[…hook-relay…]` (turn-complete events with the last reply) and
  `-c check_for_update_on_startup=false`, because an update dialog would swallow remote prompts.
- **Screen heuristics** (`src/status.ts`, tested against real captures in `test/`): approval dialogs, trust
  prompts, "esc to interrupt" (working), idle prompt.

## Security

This is remote control of your shell, so:

- The server listens only on `127.0.0.1`. cloudflared is the only way in from outside. Host headers are
  checked against `SB_PUBLIC_URL`.
- `/mcp` requires an OAuth token. Tokens come from a consent page that asks for `SB_PASSPHRASE` (5 wrong tries
  locks it for 1 minute). Tokens are stored hashed in `~/.switchboard/oauth.json`. **Delete that file to
  revoke all access.**
- There is no tool that runs arbitrary shell commands. The server only launches `claude` or `codex`, and only in
  directories under `SB_PROJECT_ROOTS`. The agents keep their own permission modes.
  `skip_permissions` is refused unless `SB_ALLOW_SKIP_PERMISSIONS=true`.
- `respond` and `send_prompt` still let a remote caller approve or ask anything the agent can do, so guard the
  passphrase like an SSH key.

## Development

```bash
npm run dev      # tsc --watch
npm test         # vitest: screen classifier + menu navigation fixtures
tmux ls          # sb-* sessions
tmux attach -t sb-<id>
```

State lives in `~/.switchboard/`: `sessions.json`, `events/`, `oauth.json`, `windows.json`, `logs/`.

## License

MIT

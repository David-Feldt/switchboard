# Switch from tmux + Ghostty to Rex

Went live on 2026-12-03 (`main` at `a5a7d79`, service restarted with `launchctl kickstart`).

## What changed

- Agents run in their own **Rex** session, driven through the `rex` CLI (`src/rex.ts`). tmux and Ghostty are no
  longer used (`src/tmux.ts` and `src/ghostty.ts` are gone).
- Each Rex session is named after the session's spoken label, or the project folder when there is none. Switchboard
  tracks sessions by the Rex session and block IDs stored in `sessions.json`, not by name.
- `start_session` runs agents in the background by default (`show_window: false`). `show_session` and `show_window`
  switch the Rex app to the session. `close_window` was removed.
- New settings: `SB_REX` (default `/usr/local/bin/rex`), `SB_REX_CLIENT` (which Rex app `show_session` switches)
  and `SB_STATE_DIR` (default `~/.switchboard`). `SB_TMUX` is no longer read.

## Sessions that were running in tmux

They keep running, but Switchboard no longer sees or controls them. At the switch these were left untouched:
`sb-9b99`, `sb-c399` ("repo cleanup") and `blueprint-instructions-dev` (not started by Switchboard). Use them
directly (`tmux attach -t <name>`). Their old entries in `sessions.json` have no Rex IDs, so they count as exited and
are removed by the normal one-day cleanup. Their hooks still work: `hook-relay.js` writes to `~/.switchboard` when
`SB_STATE_DIR` is unset.

## Known limitations

- Rex captures leave out blank rows under the last line, so after a screen clear (e.g. Claude's `/clear`) some
  older scrollback can be read as part of the screen and briefly affect the detected status.
- Codex prints replies above blank lines; a small `read_output` `lines` value can miss them. Use more lines or
  `mode: "transcript"`.
- Every agent session appears in the Rex app's sidebar. Closing one there ends the agent.

## Rolling back

Check out `795af61` (the last tmux + Ghostty version), run `npm run build`, delete `dist/rex.js`, and restart the
service with `launchctl kickstart -k gui/$(id -u)/com.switchboard.server`. Sessions started in Rex will no longer
be visible to Switchboard.

## 2026-12-11: Missing-pane recovery

A saved session could retain a deleted pane while its parent Rex session remained alive.
The process lookup then threw `block target ... not found`, aborting `list_sessions`
for every session. Session views now treat explicit missing-target errors during
process inspection or screen capture as exited; unrelated errors still surface.
The existing exited-session cleanup remains responsible for aging out stale entries.

Validation: all 33 tests passed, TypeScript build passed, and an MCP `list_sessions`
request against the real Rex sessions returned successfully (previously reproduced
the missing-pane error). Three regressions cover healthy-session listing beside a
stale pane, closure during capture, and propagation of unrelated errors.

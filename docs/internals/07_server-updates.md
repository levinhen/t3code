# Server updates

## Launcher ownership and compatibility

A [stable launcher](../../apps/server/src/serviceLauncher.ts) owns the runtime selected by systemd,
launchd, or Task Scheduler and is the only runtime writer of durable service state. Server children
request updates over inherited IPC and never rewrite their service definition. Foreground CLI
processes do not self-update.

Remote updates replace only the server child, not the launcher, so every existing background service
lags behind after a launcher-protocol bump. Keep new server runtimes compatible with the previous
launcher protocol unless impossible, and validate protocol compatibility during preflight.

Older launchers give a trial a fixed deadline, and a fix to it never reaches a service that already
runs one. So a launcher that waits for migrations says so in its context, and without that the
staged target's preflight refuses a remote update that is likely to outlast the deadline and points
at `t3 update --yes`. Do not infer this from the protocol, which did not change, or from the
installed unit: a committed update repoints the unit while the old launcher keeps running. The first
nightlies that wait do not say so and are treated like older launchers. That refuses only a retry
after a timeout, since they have already run the migrations that are too slow. A local
`t3 update` passes the same arguments, but must never be refused this way: it has no deadline and is
the way out. Only the server's own request runs the preflight with the launcher's context and no
agent thread id. A local update clears the context, but older CLIs pass on what their shell
inherited. T3 terminals and most agents set the thread id, which covers those; an agent shell that
does not can still be refused, so the message says to use a terminal outside T3 Code.

Installations use exact versions and stage/preflight before publishing an immutable runtime so
restarts never depend on npm cache eviction or a moving tag.

## Commit boundary and database rollback

1. Record the pending update durably (atomic rename + fsync) before stopping the old child.
2. Refuse the update if a database snapshot will not fit on disk. The launcher copies the main file
   under a WAL read transaction while the server runs, reflinking it on Linux when the filesystem
   can. A reflink costs time per extent, so cloning a fragmented database can take as long as
   copying it; neither should count as downtime. The space check only covers a clone, so a failed
   reflink falls back to the offline copy instead of a full copy beside the live server. Before
   the clone, the launcher retries a best-effort checkpoint up to the snapshot. This makes it
   unlikely that a later checkpoint writes the main file mid-clone, which on XFS stalls every
   reader behind the clone. A long-running older reader can still prevent it, and the clone goes
   ahead anyway because correctness comes from the WAL. The offline backup clones after the stop
   where a clone can't run beside the server: macOS `cp -c`, XFS before Linux 6.7 and btrfs
   before 6.10, which block every read for the whole clone. The launcher copies the WAL after
   shutdown and checks that SQLite sees the same page count and latest event as the stopped
   database; a failed check falls back to an offline copy.
   Never overwrite a published snapshot on retry. Files outside SQLite (such as attachments) are
   outside rollback.
3. Start the new runtime as a trial. It must finish migrations, acquire fallible dependencies, bind
   HTTP, and hold long-running roots at the activation gate before reporting `prepared`.
   Migrations scale with the database, so the trial reports `migrating` while they run and the
   launcher restarts its deadline on each report. Launchers that predate the report ignore it.
4. Only after the launcher commits the new version durably and replies `committed` may the child
   release activation gates and accept work. A failed or timed-out trial stops and restores the
   snapshot before booting the old version. Another process (a CLI command, a duplicate server, a
   `sqlite3` session) can have the database open, and copying over files it holds corrupts the
   restore. Copy in place under SQLite's exclusive lock. SQLite grants it only when no other
   connection holds state for the database, and a connection that opens or first reads later
   waits. That needs a copy into the same file: macOS `cp -c` replaces the file, so there a
   connection opened earlier keeps the old one. If a process keeps the database open, restore
   into a new file and rename it into place, so that process keeps the old files. Copy in place
   without the lock only when nothing shows another process: SQLite cannot lock the file at all
   (a full disk, not a database), or on Windows, where the lock is untested. A restore that runs
   out of space waits and retries inside the launcher: exiting would use up the service manager's
   restart limit and leave the service down after space is freed. Keep that snapshot
   through service restarts in case the old version cannot open the restore. Mark it `.retained`
   only after recording the outcome.
   The next valid update request reclaims it even if a reinstall cleared the update record.

## Client acknowledgement

An accepted update RPC is only pending. Clients correlate the launcher's update ID with the
reconnected ready state to distinguish commit from rollback. Desktop updates use a two-phase handoff
(prepare token while connected, commit after receiving it) because installing stops the bundled
backend.

## Recovering interrupted threads

- On startup, retire effects tied to the lost process before admitting new work.
- Persist restart-continuation intent in the durable outbox and wait for activation before running
  it so slow providers never delay readiness or the launcher's commit boundary.
- Cap consecutive crash recoveries per unfinished turn so a crashing turn cannot loop forever.
- Never auto-continue a turn that is archived, settled, snoozed, user-stopped, or waiting on a
  blocking user action (approval, question, or secret).

## Handing running turns to the next server (macOS)

A requested hot swap (every Fork install over a running app; see
[fork-desktop-install.sh](../../scripts/fork-desktop-install.sh)) keeps ACP agents, Codex
app-servers, and Claude Code CLIs running across a server restart instead of relying on restart continuation
alone. On macOS they run under a detached
[provider keeper](../../apps/server/src/providerKeeper/ProviderKeeper.ts) instead of as server
children. The usual recovery path still runs: the next server starts its restart continuation, and
a protocol's [handoff shim](../../apps/server/src/providerKeeper/handoffProtocol.ts) joins it to the
turn the agent is still running, so the agent sees no second prompt. If the next server cannot adopt
the agent, the continuation starts cold as before.

- The keeper stops a server's agents as soon as that server disconnects, unless the server held
  them first. A crash must never leave orphaned agents behind, so holding happens only when a hot
  swap is requested.
- The next server may talk to a keeper started by an older build, because the keeper runs from the
  old app bundle. Keep the keeper protocol additive or bump its version, which is part of the socket
  name. A bump makes that update a cold restart, and the new server must first stop what the old
  keeper holds, or the held agent and the restarted one would both run the turn. Installers must
  replace the bundle with new files and never rewrite them in place. They also must not wait for
  every process running the bundle's binary to exit before opening the new app: the keeper and
  helpers of held agents (such as `acp-mcp-bridge`) run that binary too and stay up until the next
  server adopts them.
- Only agents whose every running turn the next server continues are held (the threads
  `prepareForShutdown` recorded). One Codex app-server serves every thread of an instance, so a
  running subagent or a thread that is not continued keeps the whole app-server on the cold path.
  Its commands (background terminals) outlive their turn and count the same way; recovery continues
  their threads because a root command wakes the agent when it ends. On an idle thread the shim
  answers that continuation with a turn Codex never runs (`KEPT_IDLE_TURN_PREFIX`, so native rollback
  skips it), replays the commands into it and ends it, so the next adapter keeps them as background
  work. A held agent nobody adopts runs unobserved until the keeper's hold timeout stops it.
- After a hold, the old server must not reach the agent. Its writes are dropped, its requests fail
  at once, and `process.kill` is intercepted for held process groups. A new way to signal agents
  that bypasses `process.kill` would kill handed-over agents.
- Held agents keep the T3 MCP token they launched with ([hotSwap.ts](../../apps/server/src/providerKeeper/hotSwap.ts)
  hands the credentials over), and the next server may give an adopted Claude CLI a new one mid-turn.
  A token issued for such a thread names the handed-over provider session, because preview tab
  ownership and MCP request ids key on it. A held agent can also call before its continued run
  exists, so [handedOverCalls.ts](../../apps/server/src/mcp/handedOverCalls.ts) holds those tool
  calls briefly instead of letting live-caller checks refuse them.
- Before stopping or quitting the old backend for a hot swap, [DesktopForkInstaller.ts](../../apps/desktop/src/app/DesktopForkInstaller.ts)
  drains `/mcp` and `/mcp/up/*` over [hotSwapMcpDrain.ts](../../apps/server/src/providerKeeper/hotSwapMcpDrain.ts)'s
  local `drain-<pid>.sock` so in-flight calls finish before `SIGTERM` (and `DesktopBackendManager`'s
  5 s `forceKillAfter`) cuts them, without raising upstream `HTTP_PREEMPTIVE_SHUTDOWN_GRACE_MS = 0`.
  New calls during drain fail fast with `503` + `x-t3-mcp-draining: 1` (retried pre-dispatch by
  `AcpMcpStdioBridge` and held on the new server by `httpResponseErrorGuard.ts`), while user-waiting
  calls (`search_secrets`, `requestThreadApproval`) and long waits (`waitForThread`, `waitForTask`)
  cancel pending cards and return immediately instead of stalling the 30 s cap.
- Surviving Chrome-extension preview tabs for continued threads are handed over alongside MCP
  credentials in [hotSwap.ts](../../apps/server/src/providerKeeper/hotSwap.ts) and restored into
  `PreviewManager` before the extension reconnects. Both handed-over and re-issued tokens for a
  hot-swapped session carry `hotSwapped: true`, so [PreviewAutomationBroker.ts](../../apps/server/src/mcp/PreviewAutomationBroker.ts)
  reclaims a surviving live tab by session id or returns an `afterHotSwap` tab-not-found error
  telling the agent to call `preview_status` first.
- A turn waiting on an approval, question, or other agent-initiated control request is not held. That
  request belongs to the old server's connection, so the turn takes the cold path.
- The hold hands the next server only the agent output this server had not read, so this server must
  store everything it read. Ingestion holds streamed text back until a Markdown boundary (or the
  whole turn), so shutdown waits for ingestion to store that text after releasing sessions and
  before reconciliation closes the runs.
- A continuation that joins a held turn marks its notice `keptRunning`. The agent's next text then
  continues the reply the earlier run left cut, and clients show the two as one message after the
  restart notice (`joinKeptRunningReplies`), so a table or list is not split in two. Clients also
  hide the earlier run's "server shut down" notice there, since nothing was cancelled for the user.
- A joined continuation is not a cold restart, so recovery steps meant for a freshly started agent
  must skip it. Antigravity's cancel of the session agy auto-resumes at startup would end the held
  turn and its commands, so the ACP adapter asks the keeper (`continueInFlightPrompt`) first.
- Claude Code CLIs are adopted by Claude session id with explicit launch compatibility checks
  (ignoring `--session-id` vs `--resume` while refusing forks, rollbacks, or model/permission/tool
  changes). The CLI accepts repeated `initialize` (replacing hooks) and `mcp_set_servers` mid-turn;
  on continuation join, `ClaudeAdapterV2` adopts the running turn's prompt uuid from the shim
  snapshot and marks it started so echoed frames and `command_lifecycle` settle cleanly. Turns with
  a queued steer, an in-flight control request, or in-process SDK MCP servers take the cold path.
- An agent with no prompt open is held too when its thread is continued, if the work it awaits
  reports back by itself: a Claude CLI whose background roster holds only shells and subagents, and
  Antigravity (`handOffIdle`), whose awaited commands hold its turn open. The shim answers the
  continuation itself, so the agent never sees it; Claude's also replays the CLI's last roster and
  the start of each subagent still running, so the next adapter puts the subagent's later output in
  the child thread it already has. Startup recovery has already cleared what the next adapter
  needs, so the continuation carries it: Claude's awaited task ids (`awaitedBackgroundTaskIds`),
  and the source run's cancelled command rows marked `completionWake` (`awaitedCommands`), which
  `AcpAdapterV2` takes over so the joined turn stays Working until they end. Grok's background
  tasks keep the cold path: they need adapter state the next server cannot rebuild.
- [HotSwapMatrix.test.ts](../../apps/server/src/providerKeeper/HotSwapMatrix.test.ts) records
  which agent states each provider joins or restarts cold, running the real adapter on its mock
  agent through a real keeper. A new held state or keeper protocol needs its row there. What a live
  swap did to each thread, and why, is in the
  [restart log](../operations/04_observability.md#local-traces-and-event-loop-stalls). Providers
  that do not spawn through the keeper (Cursor, Grok, Muse Code, OpenCode, Pi) always restart cold.
- Linux keeps agents in their cgroup lease and Windows has no process groups, so both still run
  agents as server children.

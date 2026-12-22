# Subagents and delegation

T3 Code supports running parallel agents—either spawned natively by a provider or delegated through T3 Code's orchestration tools—so a parent thread can split up research, implementation, or reviews across models, worktrees, or machines.

## Two kinds of subagents

| Type                         | How it starts                                                                                                                                                                        | Interactive?                                | Where approvals go                                       |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------- | -------------------------------------------------------- |
| **T3-delegated subagent**    | Agent calls `t3_dispatch` with a `sub` item (supports choosing another provider/model, an isolated git worktree, or a [linked machine](./remote-access.md#link-another-environment)) | Yes—has its own composer                    | In the child thread (and surfaced via parent)            |
| **Provider-native subagent** | Spawned internally by Claude, Codex, Grok Build, Antigravity, fx, or Pi                                                                                                              | Read-only—message the parent thread instead | Bubbles up to the parent thread with the subagent's name |

## Direct assignments

In an existing main thread, start a message with one or more model chips (`@opus`, `@codex`, and so on) to start a separate conversation with each selected model. Each gets the same task and attachments, plus the thread's recent conversation. Their answers appear in the thread without waking the main agent. Mentions later in the message are only references.

On web and desktop, select **Reply** under an answer to continue that conversation: the model keeps what it already knows and is told only what was said since. A leading model chip always starts a new conversation, so use one when the next task is unrelated. The main agent sees those answers the next time you message it.

The main thread and its T3-owned children can send each other requests and notifications using `room_post` and read them with `room_read` (`scope: "family"`). `@main` names the main thread; `room_read` lists the other handles. This conversation is private to the thread family, separate from any task group's room. Tasks agents start with `t3_dispatch` keep their normal result delivery.

## Have another model review the changes

Once a thread has changed files, a **Review changes** bubble shows above the composer on web and desktop. Click it and the thread's agent sends its changes to a model from another vendor, then checks each finding itself and tells you which ones it took and why. While a turn is running the bubble reads **Review when done** and queues the review behind it.

The bubble names the reviewer. Click the name to choose another model or effort; T3 Code remembers your choice for each vendor whose work is reviewed. The review covers only what the thread changed, so other edits in the same folder are left out.

## Follow and manage subagents

- Expand the work duration and select a subagent to see its timeline. Use **Show more** to reveal the remaining agents in place and **Show less** to shorten the list. On mobile, tap the agent count beside the collapsed duration to open **Agents**.
- **Results**: The subagents an agent starts in one turn report back together once all have finished, so the agent is woken once. A subagent that fails or is stopped reports right away. The agent can give a subagent more work, or redirect it, without starting a new one.
- **Side panel vs. main view**: On web and desktop, subagents open as a tab in the right panel by default (`Cmd`/`Ctrl`-click or middle-click opens in the main view). Change the default in **Settings → Chat → Open subagents and side chats in**.
- **Stopping & archiving**: Pressing **Stop** on a parent thread also stops its delegated subagents. Wait for or cancel active delegated tasks before archiving the parent thread.
- **Permissions**: A delegated subagent can never exceed its parent thread's [permission mode](./permission-modes.md).
- **PR watching**: Subagents cannot watch pull requests—the parent thread watches PRs instead.
- **Linked machines**: Delegating to a linked machine runs a regular thread on that host and wakes the parent when done; you can watch it live (read-only) without pairing directly ([Read a linked machine's threads](./remote-access.md#read-a-linked-machines-threads)).

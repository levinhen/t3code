# Subagents and delegation

T3 Code supports running parallel agents—either spawned natively by a provider or delegated through T3 Code's orchestration tools—so a parent thread can split up research, implementation, or reviews across models, worktrees, or machines.

## Two kinds of subagents

| Type                         | How it starts                                                                                                                                                                        | Interactive?                                | Where approvals go                                       |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------- | -------------------------------------------------------- |
| **T3-delegated subagent**    | Agent calls `t3_dispatch` with a `sub` item (supports choosing another provider/model, an isolated git worktree, or a [linked machine](./remote-access.md#link-another-environment)) | Yes—has its own composer                    | In the child thread (and surfaced via parent)            |
| **Provider-native subagent** | Spawned internally by Claude, Codex, Grok Build, GitHub Copilot, Antigravity, fx, or Pi                                                                                              | Read-only—message the parent thread instead | Bubbles up to the parent thread with the subagent's name |

## Talk to several models in one thread

In an existing main thread, start a message with one or more model names (`@opus`, `@codex`, and so on) to send it to those models. Each gets the same task and attachments, plus the thread's recent conversation, and answers in the thread without waking the main agent. Name the thread's own model as well and it answers alongside the others. A message that opens with no name goes to the main agent, and a name later in the message is only a reference.

Models you invite share the main thread’s sidebar row and Status card. Their questions and approval requests appear there too. Tasks that those models delegate still appear as subagents.

A model you name again continues where it left off: it keeps what it already knows and is told only what was said since. For a second opinion without that memory, ask for a new one: choose **New** and the model's name in the `@` menu, or type `@new` before the name. The earlier one keeps working on its own task. The main agent sees everyone's answers the next time you message it.

On web and desktop, every thread reads as a chat. With more than one model in it, each answer opens with its author's picture and name, and holds the work that led to it:

- **Choose who gets the message**: Click the picture left of the text, or type a name. **Follow up** under an answer quotes it and addresses its author.
- **Write to a model that is still working**: The message joins its work when the model can take one without cutting off a tool, and is next in line otherwise. **Stop** on its answer stops only that model.
- **Ask another model while the main agent works**: The main agent is not interrupted. Its turn stays in one piece above your message, and an approval it waits for stays open.
- **Follow one model**: Thread details lists the models with what each is doing and how full its context is. Click one to see only its messages and yours to it, or **Also show** to add another. A count marks new answers from models you are not showing.

The main thread and its T3-owned children can send each other requests and notifications using `room_post` and read them with `room_read` (`scope: "family"`). `@main` names the main thread; `room_read` lists the other handles. This conversation is private to the thread family, separate from any task group's [notice board](./notice-board.md). Tasks agents start with `t3_dispatch` keep their normal result delivery.

## Have another model review the changes

Once a thread has changed files, a **Review changes** bubble shows above the composer on web and desktop. Click it and the thread's agent sends its changes to a model from another vendor, then checks each finding itself and tells you which ones it took and why. While a turn is running the bubble reads **Review when done** and queues the review behind it.

The bubble names the reviewer. Click the name to choose another model or effort; T3 Code remembers your choice for each vendor whose work is reviewed. The review covers only what the thread changed, so other edits in the same folder are left out.

## Follow and manage subagents

- Expand the work duration and select a subagent to see its timeline. Use **Show more** to reveal the remaining agents in place and **Show less** to shorten the list. On mobile, tap the agent count beside the collapsed duration to open **Agents**.
- **Results**: The subagents an agent starts in one turn report back together once all have finished, so the agent is woken once. A subagent that fails or is stopped reports right away. The agent can give a subagent more work, or redirect it, without starting a new one.
- **Talking to a subagent yourself**: Open a subagent and write to it. Once its task is done, its answer to you does not wake the parent; the parent reads your messages and the answers together at the start of its next turn. To let the parent know sooner, ask the subagent to tell the main thread. If you answer a question the subagent asked during its task, the result still reports back as usual.
- **Side panel vs. main view**: On web and desktop, subagents open as a tab in the right panel by default (`Cmd`/`Ctrl`-click or middle-click opens in the main view). Change the default in **Settings → Chat → Open subagents and side chats in**.
- **Fewer status updates**: Turn on **Settings → Labs → Fold background updates** on each device to fold short subagent and pull request updates once a newer reply replaces them. Answers to your messages and longer updates stay in view.
- **Stopping & archiving**: Pressing **Stop** on a parent thread also stops its delegated subagents. Wait for or cancel active delegated tasks before archiving the parent thread.
- **Deleting**: On web and desktop, open the subagent in the main view and choose **Delete** from its title menu. On mobile, touch and hold a finished subagent in **Agents** and choose **Delete**.
- **Permissions**: A delegated subagent can never exceed its parent thread's [permission mode](./permission-modes.md).
- **Speed**: `service_tier` in Codex's `config.toml` does not turn on Fast or Ultrafast for a task on a different model than its parent. Those speeds need the agent to pick them, or you to save them with your default or fallback model.
- **PR watching**: Subagents cannot watch pull requests—the parent thread watches PRs instead.
- **Linked machines**: Delegating to a linked machine runs a regular thread on that host and wakes the parent when done; you can watch it live (read-only) without pairing directly ([Read a linked machine's threads](./remote-access.md#read-a-linked-machines-threads)).

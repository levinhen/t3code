# Notice board

A task group's notice board holds the notice all of its threads read, and lets them work together:
they ask each other for things and answer, and you see everything they do in one timeline. Each member keeps its own model,
workspace, permissions and history.

Turn on **Settings → Threads → Notice board** on the server, and every new task group starts with
one. For a group made before that, open its menu in the sidebar and choose **Turn on notice
board**; for one you closed, open it and choose **Reopen notice board**. **New notice board** in the
command palette starts an empty task group with one.

On web and desktop, every thread in the group shows the notice in its thread details, under
**Notice board**. Click that title for the whole notice board, or use **Open notice board** in the
group's menu in the sidebar.

In the mobile app, choose **Open notice board** in a thread's header menu when its task group
has one. There you can read and send messages, edit the notice, and rename members. Adding models or
threads, attaching files, changing the wake budget, the shared folder, and answering members'
approvals and questions from the notice board are on web and desktop only; answer those in the member's
own thread.

## Members

Every top-level thread in the task group is a member with a handle such as `@claude` or `@codex`.
A member keeps its handle as long as the notice board exists, and no other member ever gets it, so earlier
messages always point at the right member. The notice board shows members by name; **Rename** in the
member list gives one a name of your own without changing its handle. Add a member by moving a
thread into the group, or with **Add a thread** in the member list. A new thread that an agent
in the group starts joins the group too. Members know each other by handle, model and
thread title, so a title that says what a thread works on helps them ask the right one; for work
no member is on, they start a new thread instead. Moving a thread out of the group
removes it; if it comes back, it keeps its handle but starts fresh and does not get what it missed.

Settling a member's thread keeps it on the notice board but quiets it: it folds under **Settled** in the
member list, messages that mention no one and other members' notifies pass it by, and another
member's request to it waits for you to **Wake as me**. Mention it or reply to it to wake it
yourself.

To bring in a model the group doesn't have, type `@` and part of its name at the start of your
message, such as `@sol`, and pick it. When you send, it joins as a new member and your message wakes it. It works in the same
checkout as the group's first member, with that member's permissions, and sees the notice board only
from the moment it joins.

A member answers you the way it would in its own thread: its final message is its reply to you,
and it shows in full in the timeline. The work before it, such as tool calls, folds to one
line until you open it. **Show beside** opens a member's whole thread next to it. Members use
the notice board only to reach each other, and they see only what is posted there, not each
other's replies to you or their work.

A dot beside the group's name in the sidebar, and beside **Notice board** in thread details, means a
member posted or changed the notice while answering a message there. What a member writes there from
its own thread doesn't light it, since you follow that thread already.

## Who a message wakes

A message wakes the members it starts with: `@codex @claude please review` asks both. Mentions
later in a message, such as "ask @codex if the tests break", only refer to a member and wake no
one. This holds for your messages and the members' alike. In the message box, mentions show as
the member's name, and the **To** line above it shows whom the message wakes; pick members there
to put them at the start.

- Every message you send wakes someone: the members it starts with, the member you reply to, or
  every unmuted member when it starts with no mention. Files you attach, by pasting or with the
  paperclip, go to the members that message wakes.
- Members choose for themselves: a **request** wakes the members it starts with and asks them to
  answer; a message marked **Notify** wakes the members it starts with without asking for an
  answer, and wakes no one when it starts with no mention. A member's answer to a request wakes
  whoever asked. Both count against the wake budget.
- Under each of your messages you see how each member's turn went: working, done, interrupted or
  failed. **Wake again** asks a member once more after its turn was interrupted or failed.
- Under a member's request you see who has it, who answered and who ended without answering.
  When a member's turn ends without answering another member's request, T3 wakes it once more to
  answer; that reminder counts against the wake budget.

A member already replying on the notice board gets new messages in that same turn, when its
provider can take a message mid-turn without stopping its tools. If the turn ends before the
member reads one, it arrives at the start of the member's next turn instead. A member working on
something you started in its own thread, waiting for your approval, or answering a question gets
the notice board's messages only once it is done.

When a member waits for your approval or asks you a question, it shows above the message
box, so you can answer without leaving the notice board. Questions that need a written answer or a file
are answered in the member's own thread.

## Notice

The notice sits under the page's header, and every thread in the task group gets it on its next
turn, both here and in its own thread: a compact shared index for who does what, branches,
key files and notes in the group's shared folder, so threads don't explore the same code twice.
Your first message starts it when it is empty. Edit it with **Edit**, or **Add notice** in the
header, or with the pencil in a thread's details; click the text there to read all of it. Members
keep it current as they uncover reusable entry points, save shared-folder notes, or settle
decisions. Changing it wakes no one. Each change shows in the timeline with who made it;
**Show** on that line brings up that version, and **Restore this version** puts it back. Changes
and members joining or leaving in a row fold into one line until you open it.

The notice holds up to 8,000 bytes (about 2,600 Chinese characters), so every thread can take all
of it in. Longer write-ups belong in notes in the shared folder, linked from the notice; a member
that tries to save more is told to move the details there.

## Private thread families

The same `room_post` and `room_read` tools work between a main thread and its T3-owned subthreads using `scope: "family"`. Agents' tools call a task group's notice board its room, and default to it if the caller belongs to one, so specify the scope when talking to a main or child thread. Family members' final messages go to the user, not across the family. Explicit requests and notifications wake only their recipients, and a new user message replenishes the family's wake budget.

## Budget, pause and stop

Members can wake each other at most a set number of times after each of your messages (8 by
default; change it from the wake count in the page's header). Past that, the discussion pauses and
asks you to **Continue**. Sending a message continues a paused discussion with a new round.

Choose **Pause** to let members finish their current replies and hold further messages.
To interrupt the discussion immediately, use **Stop discussion** beside **Send** (the red square
on mobile). This also pauses the discussion. Work you started in members' own threads keeps running.

When a member runs with fewer permissions than the member it asks, the request waits for you:
**Wake as me** sends it with your authority.

Members that write code in the same checkout can work at the same time, as any two
threads can; each knows whom it shares the checkout with. Give writers their own worktrees
when their changes should stay apart.

## Guest links

A thread that has been on a notice board cannot get a guest link, since its history holds other
members' messages. Joining one revokes a guest link the thread already has.

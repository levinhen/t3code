# Notice board and shared folder

Every task group keeps two things its threads share: a notice that each of them reads on its next
turn, and a folder for the plans, reviews and other files they write for each other.

To see both, open a thread in the group and click the megaphone in its title bar. **Notice board**
opens in the side panel, with the notice above the files in the shared folder. It is also in the
panel's **+** menu, in the group's menu in the sidebar, and in the command palette. Click a file to
open it in its own tab.

New task groups start with a notice board while **Settings → Threads → Notice board** is on for the
server. For a group without one, open the panel and choose **Turn on notice board**. To stop using
one, choose **Close notice board** in the panel's **⋯** menu; **Reopen notice board** brings it back
with its notice.

A dot on the megaphone, and beside the group's name in the sidebar, means a thread changed the
notice, or something there waits for you. Changes made while a thread works on what you asked it
don't light the dot.

## Notice

The notice is a short index: who does what, branches, key files, and which files in the shared
folder to read. It keeps threads from exploring the same code twice. Agents keep it current as they
work, and you can edit it with the pencil. Changing it wakes no one.

It holds up to 8,000 bytes (about 2,600 Chinese characters), so every thread can take all of it in.
Longer write-ups belong in the shared folder, linked from the notice; an agent that tries to save
more is told to move the details there.

## Shared folder

Agents in the group, and the agents they delegate to, keep plans, reviews and codebase notes here,
and fix or delete the ones that stop being true. Completing or ungrouping the group deletes the
folder (an undone ungroup keeps it), so keep anything that must last in your repository.

## How threads work together

While the notice board is on, threads in the group can message each other. Each has a handle, such
as `@claude` or `@codex`, that stays its own for as long as the board exists. Agents know each other
by handle, model and thread title, so a title that says what a thread works on helps them ask the
right one.

A thread can ask another for something, which wakes it and expects an answer, or just let it know.
These messages are for the agents. What a thread has to tell you is in its own conversation, as
always.

- A thread that is already working gets a message in that turn when its provider can take one
  without stopping its tools, and at the start of its next turn otherwise. A thread working on
  something you started, or waiting for your approval or answer, gets it once it is done.
- When a thread's turn ends without answering a request, T3 wakes it once more to answer.
- Threads can wake each other 8 times after each message you send to any of them. Past that, their
  messages are held until you write to one of them again or choose **Continue** in the panel.
- A request to a thread with more permissions than the sender, or to a thread you settled, waits for
  you. **Deliver** in the panel sends it with your permissions.

Threads that write code in the same checkout can work at the same time, as any two threads can.
Give them their own worktrees when their changes should stay apart.

A thread moved out of the group stops getting the notice and messages. If it comes back it keeps its
handle, but does not get what it missed.

## In the mobile app

Choose **Open notice board** in a thread's header menu, or in the group's menu. There you can edit
the notice, read what threads wrote to each other, and write to them yourself. A message wakes the
threads whose handles it starts with, or every thread when it starts with none. The red square stops
the work threads started for each other and holds further messages; work you started in a thread
keeps running. The shared folder is on web and desktop only.

## Private thread families

A main thread and its T3-owned subthreads can message each other the same way, separately from any
task group. Agents do this with the `room_post` and `room_read` tools and `scope: "family"`; without
a scope, a thread in a task group reaches the group. What a family member has to tell you stays in
its own conversation.

## Guest links

A thread that has been in a group with a notice board cannot get a guest link, since its history can
hold other threads' messages. Joining such a group revokes a guest link the thread already has.

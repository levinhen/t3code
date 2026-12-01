import { ThreadId, TaskGroupId, type RoomState } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import type { RoomSpeaker } from "./room.logic";
import { RoomComposer } from "./RoomComposer";

const member = (handle: string, name = handle, title: string | null = null): RoomSpeaker => ({
  threadId: ThreadId.make(`thread-${handle}`),
  handle,
  name,
  title,
  provider: undefined,
});
const opus = member("claude", "Opus 5.5 xh", "实现群聊 Phase 2");
const gpt = member("codex", "GPT-6.2 high", "Review the room UI");
const state = (fields: Partial<RoomState> = {}): RoomState => ({
  roomId: TaskGroupId.make("room"),
  status: "open",
  version: 1,
  lastSeq: 3,
  pausedAt: null,
  pauseReason: null,
  goalSeq: null,
  budgetPerBatch: 8,
  batch: null,
  ...fields,
});

it("picks a member with @, then sends a message that mentions it", async () => {
  const onSend = vi.fn(async () => true);
  await using screen = await render(
    <RoomComposer
      speakers={[opus, gpt]}
      state={state()}
      disabled={false}
      reply={null}
      onCancelReply={() => {}}
      onContinue={() => {}}
      onSend={onSend}
    />,
  );
  const input = screen.getByRole("textbox", { name: "Message the room" });
  await userEvent.type(input, "please review, @co");
  await expect
    .element(page.getByRole("option", { name: "GPT-6.2 high (Review the room…) @codex" }))
    .toBeVisible();
  await userEvent.keyboard("{Tab}");
  await expect.element(input).toHaveValue("please review, @codex ");
  await expect.element(screen.getByText("Wakes GPT-6.2 high (Review the room…)")).toBeVisible();
  await userEvent.keyboard("{Enter}");
  expect(onSend).toHaveBeenCalledWith({
    text: "please review, @codex",
    mentions: ["codex"],
    replyTo: null,
  });
});

it("finds a member by its thread title and inserts its handle", async () => {
  await using screen = await render(
    <RoomComposer
      speakers={[opus, gpt]}
      state={state()}
      disabled={false}
      reply={null}
      onCancelReply={() => {}}
      onContinue={() => {}}
      onSend={async () => true}
    />,
  );
  const input = screen.getByRole("textbox", { name: "Message the room" });
  await userEvent.type(input, "@群聊");
  await expect
    .element(page.getByRole("option", { name: "Opus 5.5 xh (实现群聊 Phase 2) @claude" }))
    .toBeVisible();
  await expect.element(page.getByRole("option", { name: /@codex/u })).not.toBeInTheDocument();
  await userEvent.keyboard("{Tab}");
  await expect.element(input).toHaveValue("@claude ");
});

it("a handle typed out in full asks that member", async () => {
  const onSend = vi.fn(async () => true);
  await using screen = await render(
    <RoomComposer
      speakers={[member("alpha"), member("beta")]}
      state={state()}
      disabled={false}
      reply={null}
      onCancelReply={() => {}}
      onContinue={() => {}}
      onSend={onSend}
    />,
  );
  const input = screen.getByRole("textbox", { name: "Message the room" });
  await userEvent.type(input, "@beta check the banner");
  await expect.element(screen.getByText("Wakes beta")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "beta", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
  await userEvent.keyboard("{Enter}");
  expect(onSend).toHaveBeenCalledWith({
    text: "@beta check the banner",
    mentions: ["beta"],
    replyTo: null,
  });
});

it("a reply asks the member it answers", async () => {
  const onSend = vi.fn(async () => true);
  await using screen = await render(
    <RoomComposer
      speakers={[opus, gpt]}
      state={state()}
      disabled={false}
      reply={{ seq: 2, author: "Opus 5.5 xh", mention: "claude" }}
      onCancelReply={() => {}}
      onContinue={() => {}}
      onSend={onSend}
    />,
  );
  await expect.element(screen.getByText("Wakes Opus 5.5 xh (实现群聊 Phase 2)")).toBeVisible();
  await expect.element(screen.getByRole("switch")).not.toBeInTheDocument();
  await userEvent.type(screen.getByRole("textbox", { name: "Message the room" }), "thanks");
  await userEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(onSend).toHaveBeenCalledWith({
    text: "thanks",
    mentions: ["claude"],
    replyTo: 2,
  });
});

it("offers to continue a room paused at its budget", async () => {
  const onContinue = vi.fn();
  await using screen = await render(
    <RoomComposer
      speakers={[opus]}
      state={state({ pausedAt: "2026-11-30T00:00:00.000Z", pauseReason: "budget" })}
      disabled={false}
      reply={null}
      onCancelReply={() => {}}
      onContinue={onContinue}
      onSend={async () => true}
    />,
  );
  await expect.element(screen.getByText(/Members used this round's wakes/u)).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(onContinue).toHaveBeenCalledOnce();
});

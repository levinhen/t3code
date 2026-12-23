import {
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  TaskGroupId,
  type RoomState,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";

const uploads = vi.hoisted(() => ({ started: [] as Array<{ id: string; name: string }> }));
vi.mock("~/lib/attachmentUploadQueue", async (importOriginal) => {
  const { create } = await import("zustand");
  const store = create(() => ({ uploadsByImageId: {} as Record<string, unknown> }));
  return {
    ...(await importOriginal<object>()),
    useAttachmentUploadStore: store,
    startAttachmentUpload: (input: { readonly image: { id: string; name: string } }) => {
      uploads.started.push(input.image);
      store.setState((state) => ({
        uploadsByImageId: {
          ...state.uploadsByImageId,
          [input.image.id]: { status: "ready", attachmentId: `pending-${input.image.name}` },
        },
      }));
    },
    releaseAttachmentUpload: () => {},
    getUploadedAttachments: (input: {
      readonly images: ReadonlyArray<{
        type: string;
        id: string;
        name: string;
        mimeType: string;
        sizeBytes: number;
      }>;
    }) =>
      input.images.map((image) => ({
        type: image.type,
        id: `pending-${image.name}`,
        name: image.name,
        mimeType: image.mimeType,
        sizeBytes: image.sizeBytes,
      })),
  };
});
import type { RoomModelCandidate, RoomSpeaker } from "./room.logic";
import { RoomComposer, type RoomComposerHandle } from "./RoomComposer";

const member = (handle: string, name = handle, title: string | null = null): RoomSpeaker => ({
  threadId: ThreadId.make(`thread-${handle}`),
  handle,
  name,
  title,
  provider: undefined,
  tone: 0,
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
  budgetPerBatch: 8,
  readSeq: 0,
  batch: null,
  ...fields,
});

const composer = (fields: Partial<Parameters<typeof RoomComposer>[0]> = {}) => (
  <RoomComposer
    environmentId={EnvironmentId.make("environment-test")}
    speakers={[opus, gpt]}
    findModels={() => []}
    state={state()}
    disabled={false}
    reply={null}
    onCancelReply={() => {}}
    onContinue={() => {}}
    onSend={async () => true}
    {...fields}
  />
);

it("picks a member with @ as a chip, and one the message starts with asks that member", async () => {
  const onSend = vi.fn(async () => true);
  await using screen = await render(composer({ onSend }));
  const input = screen.getByRole("textbox", { name: "Message the members" });
  await userEvent.click(input);
  await userEvent.keyboard("@co");
  await expect
    .element(page.getByRole("option", { name: "GPT-6.2 high (Review the room…) @codex" }))
    .toBeVisible();
  await userEvent.keyboard("{Tab}");
  await expect.element(input.getByText("GPT-6.2 high (Review the room…)")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Remove GPT-6.2 high (Review the room…)" }))
    .toBeVisible();
  await userEvent.keyboard("please review{Enter}");
  expect(onSend).toHaveBeenCalledWith({
    text: "@codex please review",
    replyTo: null,
    attachments: [],
    invites: [],
  });
  await expect.element(input).toHaveTextContent("");
});

it("a member mentioned later in the message is only referred to", async () => {
  const onSend = vi.fn(async () => true);
  await using screen = await render(composer({ onSend }));
  const input = screen.getByRole("textbox", { name: "Message the members" });
  await userEvent.click(input);
  await userEvent.keyboard("please review, @co{Tab}");
  await expect.element(input.getByText("GPT-6.2 high (Review the room…)")).toBeVisible();
  await expect.element(screen.getByText("Wakes every member")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Remove GPT-6.2 high (Review the room…)" }))
    .not.toBeInTheDocument();
  await userEvent.keyboard("{Enter}");
  expect(onSend).toHaveBeenCalledWith({
    text: "please review, @codex",
    replyTo: null,
    attachments: [],
    invites: [],
  });
});

it("finds a member by its thread title", async () => {
  const onSend = vi.fn(async () => true);
  await using screen = await render(composer({ onSend }));
  await userEvent.click(screen.getByRole("textbox", { name: "Message the members" }));
  await userEvent.keyboard("@群聊");
  await expect
    .element(page.getByRole("option", { name: "Opus 5.5 xh (实现群聊 Phase 2) @claude" }))
    .toBeVisible();
  await expect.element(page.getByRole("option", { name: /@codex/u })).not.toBeInTheDocument();
  await userEvent.keyboard("{Tab}go{Enter}");
  expect(onSend).toHaveBeenCalledWith({
    text: "@claude go",
    replyTo: null,
    attachments: [],
    invites: [],
  });
});

it("a handle typed out in full at the start asks that member", async () => {
  const onSend = vi.fn(async () => true);
  await using screen = await render(
    composer({ speakers: [member("alpha"), member("beta")], onSend }),
  );
  await userEvent.click(screen.getByRole("textbox", { name: "Message the members" }));
  await userEvent.keyboard("@beta check the banner");
  await expect.element(screen.getByRole("button", { name: "Remove beta" })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Remove beta" }));
  await expect
    .element(screen.getByRole("textbox", { name: "Message the members" }))
    .toHaveTextContent("check the banner");
});

it("a reply asks the member it answers", async () => {
  const onSend = vi.fn(async () => true);
  await using screen = await render(
    composer({ reply: { seq: 2, author: "Opus 5.5 xh", mention: "claude" }, onSend }),
  );
  await expect.element(screen.getByText("Opus 5.5 xh (实现群聊 Phase 2)")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Remove Opus 5.5 xh (实现群聊 Phase 2)" }))
    .not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("textbox", { name: "Message the members" }));
  await userEvent.keyboard("thanks");
  await userEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(onSend).toHaveBeenCalledWith({
    text: "thanks",
    replyTo: 2,
    attachments: [],
    invites: [],
  });
});

it("the To menu puts members at the start of the message, as mentioning one from outside does", async () => {
  const ref: { current: RoomComposerHandle | null } = { current: null };
  const onSend = vi.fn(async () => true);
  await using screen = await render(composer({ ref, onSend }));
  const input = screen.getByRole("textbox", { name: "Message the members" });
  await userEvent.click(input);
  await userEvent.keyboard("ship it");
  await userEvent.click(screen.getByRole("button", { name: /To:/u }));
  await userEvent.click(page.getByRole("menuitemcheckbox", { name: /GPT-6\.2 high/u }));
  await userEvent.keyboard("{Escape}");
  await expect
    .element(screen.getByRole("button", { name: "Remove GPT-6.2 high (Review the room…)" }))
    .toBeVisible();
  ref.current?.mention("claude");
  await expect.element(input.getByText("Opus 5.5 xh (实现群聊 Phase 2)")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(onSend).toHaveBeenCalledWith({
    text: "@claude @codex ship it",
    replyTo: null,
    attachments: [],
    invites: [],
  });
});

it("offers to continue a room paused at its budget", async () => {
  const onContinue = vi.fn();
  await using screen = await render(
    composer({
      speakers: [opus],
      state: state({ pausedAt: "2026-11-30T00:00:00.000Z", pauseReason: "budget" }),
      onContinue,
    }),
  );
  await expect.element(screen.getByText(/Members used this round's wakes/u)).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(onContinue).toHaveBeenCalledOnce();
});

it("sends the files attached to a message", async () => {
  const onSend = vi.fn(async () => true);
  await using screen = await render(composer({ onSend }));
  const input = screen
    .getByLabelText("Attach files")
    .element()
    .parentElement!.querySelector("input[type=file]") as HTMLInputElement;
  await userEvent.upload(input, [new File(["notes"], "notes.txt", { type: "text/plain" })]);
  await expect.element(screen.getByText("notes.txt")).toBeVisible();
  const box = screen.getByRole("textbox", { name: "Message the members" });
  await userEvent.click(box);
  await userEvent.keyboard("see the notes{Enter}");
  expect(onSend).toHaveBeenCalledWith({
    text: "see the notes",
    replyTo: null,
    attachments: [
      {
        type: "file",
        id: "pending-notes.txt",
        name: "notes.txt",
        mimeType: "text/plain",
        sizeBytes: 5,
      },
    ],
    invites: [],
  });
  await expect.element(screen.getByText("notes.txt")).not.toBeInTheDocument();
});

const sol: RoomModelCandidate = {
  key: "model:codex:gpt-6.2-sol",
  selection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.2-sol" },
  name: "GPT-6.2 Sol xh",
  provider: undefined,
};

it("brings in a model the room lacks, under a handle no member holds", async () => {
  const onSend = vi.fn(async () => true);
  await using screen = await render(
    composer({ onSend, findModels: (query) => (query.length >= 2 ? [sol] : []) }),
  );
  const input = screen.getByRole("textbox", { name: "Message the members" });
  await userEvent.click(input);
  await userEvent.keyboard("@sol");
  await expect
    .element(page.getByRole("option", { name: "GPT-6.2 Sol xh new member" }))
    .toBeVisible();
  await userEvent.keyboard("{Tab}");
  await expect.element(input.getByText("GPT-6.2 Sol xh")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Remove GPT-6.2 Sol xh" })).toBeVisible();
  await userEvent.keyboard("review the diff{Enter}");
  expect(onSend).toHaveBeenCalledWith({
    text: "@codex-2 review the diff",
    replyTo: null,
    attachments: [],
    invites: [
      {
        selection: sol.selection,
        speaker: expect.objectContaining({ handle: "codex-2", name: "GPT-6.2 Sol xh" }),
      },
    ],
  });
});

it("drops a model whose chip the user deleted", async () => {
  const onSend = vi.fn(async () => true);
  await using screen = await render(composer({ onSend, findModels: () => [sol] }));
  await userEvent.click(screen.getByRole("textbox", { name: "Message the members" }));
  await userEvent.keyboard("@sol{Tab}{Backspace}{Backspace}never mind{Enter}");
  expect(onSend).toHaveBeenCalledWith({
    text: "never mind",
    replyTo: null,
    attachments: [],
    invites: [],
  });
});

it("offers new models only where the mention would ask them", async () => {
  await using screen = await render(composer({ findModels: () => [sol] }));
  await userEvent.click(screen.getByRole("textbox", { name: "Message the members" }));
  await userEvent.keyboard("see @sol");
  await expect.element(page.getByRole("option", { name: /new member/u })).not.toBeInTheDocument();
});

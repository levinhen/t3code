import type { LegendListRef } from "@legendapp/list/react";
import { EnvironmentId, MessageId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ComponentProps, createRef } from "react";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import "~/threadChat.css";
import { render } from "../../../test/render";
import { MessagesTimeline } from "../chat/MessagesTimeline";

type Entry = ComponentProps<typeof MessagesTimeline>["timelineEntries"][number];
const CREATED_AT = "2026-03-17T19:12:28.000Z";
const FACE_SIZE = 38;

const message = (id: string, role: "user" | "assistant", text: string): Entry => ({
  id: `entry-${id}`,
  kind: "message",
  createdAt: CREATED_AT,
  message: {
    id: MessageId.make(id),
    role,
    text,
    runId: null,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    streaming: false,
  },
});

it("keeps the speaker's face at the top while a reply longer than the drawn rows scrolls", async () => {
  const container = document.createElement("div");
  container.style.cssText = "height: 500px; width: 900px; display: flex; flex-direction: column;";
  const part = (id: string) => message(id, "assistant", `${id}\n\nA paragraph.\n\nAnother one.`);
  await using _screen = await render(
    <MessagesTimeline
      isWorking={false}
      listRef={createRef<LegendListRef | null>()}
      latestRun={null}
      turnDiffSummaries={[]}
      runs={[]}
      routeThreadKey="environment-local:thread-pinned-face"
      onOpenThread={() => {}}
      onForkFromRun={async () => {}}
      supportsConversationRollback={false}
      onRevertToTurnCount={() => {}}
      isRevertingCheckpoint={false}
      onImageExpand={() => {}}
      activeThreadEnvironmentId={EnvironmentId.make("environment-local")}
      markdownCwd={undefined}
      resolvedTheme="light"
      timestampFormat="locale"
      workspaceRoot={undefined}
      anchorMessageId={null}
      onAnchorReady={() => {}}
      onAnchorSizeChanged={() => {}}
      contentInsetEndAdjustment={0}
      emptyPlaceholderInset={0}
      liveFollowEnabled={false}
      onIsAtEndChange={() => {}}
      chatModel={{ instanceId: ProviderInstanceId.make("claude"), model: "opus" }}
      timelineEntries={[
        message("first-question", "user", "First question"),
        ...Array.from({ length: 40 }, (_, index) => part(`first-${index}`)),
        message("second-question", "user", "Second question"),
        ...Array.from({ length: 10 }, (_, index) => part(`second-${index}`)),
      ]}
    />,
    { container },
  );
  const scroller = container.querySelector<HTMLElement>(".messages-timeline-scroll")!;
  const below = (element: Element) =>
    element.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  const ownFaces = () =>
    [...container.querySelectorAll('[data-thread-face]:not([data-thread-face="pinned"])')]
      .map(below)
      .filter((top) => top > -FACE_SIZE && top < 100);
  const pinnedFace = () => {
    const slot = container.querySelector("[data-pinned-reply-face]")!;
    return slot.childElementCount === 0 ? null : below(slot);
  };
  const row = (id: string) =>
    container.querySelector<HTMLElement>(`[data-timeline-row-id="entry-${id}"]`);

  scroller.scrollTop = 0;
  await vi.waitFor(() => expect(ownFaces()).toHaveLength(1));
  expect(pinnedFace()).toBeNull();

  scroller.scrollTop = 1500;
  await vi.waitFor(() => expect(row("first-0")).toBeNull());
  expect(pinnedFace()).toBe(12);
  expect(ownFaces()).toEqual([]);

  // The end of the reply takes the face with it, and the next reply brings its own.
  await vi.waitFor(() => {
    const next = row("second-question");
    if (!next) scroller.scrollTop += 300;
    expect(next).not.toBeNull();
  });
  scroller.scrollTop += below(row("second-question")!) - 30;
  await vi.waitFor(() => expect(pinnedFace()).toBeLessThan(12));
  scroller.scrollTop += 40;
  await vi.waitFor(() => expect(pinnedFace()).toBeNull());
  expect(ownFaces()).toHaveLength(1);
});

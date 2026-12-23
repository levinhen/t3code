import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  EnvironmentId,
  MessageId,
  NodeId,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2Run,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import { RoomRunBlock } from "./RoomRunBlock";

const instance = ProviderInstanceId.make("codex");
const run: OrchestrationV2Run = {
  id: RunId.make("run-1"),
  threadId: ThreadId.make("thread-test"),
  ordinal: 1,
  providerInstanceId: instance,
  modelSelection: { instanceId: instance, model: "gpt" },
  providerThreadId: null,
  userMessageId: MessageId.make("message-1"),
  rootNodeId: null,
  activeAttemptId: null,
  status: "completed",
  requestedAt: DateTime.makeUnsafe("2026-12-01T00:00:00.000Z"),
  startedAt: DateTime.makeUnsafe("2026-12-01T00:00:00.000Z"),
  completedAt: DateTime.makeUnsafe("2026-12-01T00:01:00.000Z"),
  checkpointId: null,
  contextHandoffId: null,
};

const entry = {
  type: "run" as const,
  key: "run:thread-test:run-1",
  at: 0,
  threadId: run.threadId,
  handle: "codex",
  run,
  forRoom: true,
  posts: [],
};
const speaker = {
  threadId: run.threadId,
  handle: "codex",
  name: "GPT xh",
  title: "Fix the build",
  provider: undefined,
  tone: 0,
};

it("counts the files a run changed once its checkpoint lands", async () => {
  const checkpoint = {
    id: CheckpointId.make("checkpoint-1"),
    threadId: run.threadId,
    scopeId: CheckpointScopeId.make("scope-1"),
    runId: run.id,
    nodeId: NodeId.make("node-1"),
    parentCheckpointId: null,
    ordinalWithinScope: 1,
    appRunOrdinal: 1,
    ref: CheckpointRef.make("ref-1"),
    status: "ready" as const,
    files: [
      { path: "src/a.ts", kind: "modified", additions: 3, deletions: 1 },
      { path: "src/b.ts", kind: "added", additions: 9, deletions: 0 },
    ],
    capturedAt: DateTime.makeUnsafe("2026-12-01T00:01:01.000Z"),
  };
  const before = { ...makeThreadProjectionFixture(), runs: [run] };
  const block = (projection: typeof before) => (
    <RoomRunBlock
      environmentId={EnvironmentId.make("environment-test")}
      entry={entry}
      projection={projection}
      speaker={speaker}
      renderPost={() => null}
      onMention={() => {}}
      onShowBeside={() => {}}
    />
  );
  await using screen = await render(block(before));
  await expect.element(screen.getByTestId("room-run-changes")).not.toBeInTheDocument();
  await screen.rerender(block({ ...before, checkpoints: [checkpoint] }));
  const changes = screen.getByTestId("room-run-changes");
  await expect.element(changes).toBeVisible();
  // Variables render inside invisible direction marks.
  expect(changes.element().textContent?.replace(/[^\x20-\x7E]/gu, "")).toContain("2 files");
  await expect
    .element(screen.getByRole("group", { name: "12 additions, 1 deletions" }))
    .toBeVisible();
});

it("opens the member's thread beside the room", async () => {
  await page.viewport(1400, 900);
  const onShowBeside = vi.fn();
  await using screen = await render(
    <RoomRunBlock
      environmentId={EnvironmentId.make("environment-test")}
      entry={entry}
      projection={{ ...makeThreadProjectionFixture(), runs: [run] }}
      speaker={speaker}
      renderPost={() => null}
      onMention={() => {}}
      onShowBeside={onShowBeside}
    />,
  );
  await screen.getByRole("button", { name: "Show beside" }).click();
  expect(onShowBeside).toHaveBeenCalledWith(run.threadId);
});

it("expands a member's run into its timeline", async () => {
  const projection = { ...makeThreadProjectionFixture(), runs: [run] };
  await using screen = await render(
    <RoomRunBlock
      environmentId={EnvironmentId.make("environment-test")}
      entry={{
        type: "run",
        key: "run:thread-test:run-1",
        at: 0,
        threadId: run.threadId,
        handle: "codex",
        run,
        forRoom: true,
        posts: [],
      }}
      projection={projection}
      speaker={{
        threadId: run.threadId,
        handle: "codex",
        name: "GPT xh",
        title: "Fix the build",
        provider: undefined,
        tone: 0,
      }}
      onMention={undefined}
      renderPost={() => null}
      onShowBeside={() => {}}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Show this run" }));
  await expect
    .element(screen.getByText("Only you see this run; other members see only what is posted here."))
    .toBeVisible();
});

type TurnItemFields =
  | { readonly type: "assistant_message"; readonly text: string }
  | { readonly type: "command_execution"; readonly input: string };

/** The run's items in order, each completed a second after the last. */
function runItems(fields: ReadonlyArray<TurnItemFields>): OrchestrationV2ProjectedTurnItem[] {
  return fields.map((field, position) => {
    const at = DateTime.makeUnsafe(new Date(Date.UTC(2026, 11, 1, 0, 0, position)).toISOString());
    const base = {
      id: TurnItemId.make(`item-${position}`),
      threadId: run.threadId,
      runId: run.id,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: position,
      status: "completed" as const,
      title: null,
      startedAt: at,
      completedAt: at,
      updatedAt: at,
    };
    return {
      position,
      visibility: "local",
      sourceThreadId: run.threadId,
      sourceItemId: base.id,
      item:
        field.type === "assistant_message"
          ? {
              ...base,
              type: "assistant_message",
              messageId: MessageId.make(`message-${position}`),
              text: field.text,
              streaming: false,
            }
          : { ...base, type: "command_execution", input: field.input, output: "", exitCode: 0 },
    };
  });
}

/** A run whose timeline shows one progress message of `lines` paragraphs above its reply. */
function progressThenReply(lines: number): OrchestrationV2ProjectedTurnItem[] {
  return runItems([
    {
      type: "assistant_message",
      text: Array.from({ length: lines }, (_, line) => `Progress line ${line}`).join("\n\n"),
    },
    { type: "assistant_message", text: "Reply" },
  ]);
}

it("sizes an expanded run to its timeline and scrolls a long one", async () => {
  await page.viewport(1400, 900);
  const block = (lines: number) => (
    <RoomRunBlock
      environmentId={EnvironmentId.make("environment-test")}
      entry={entry}
      projection={{
        ...makeThreadProjectionFixture(),
        runs: [run],
        visibleTurnItems: progressThenReply(lines),
      }}
      speaker={speaker}
      renderPost={() => null}
      onMention={() => {}}
      onShowBeside={() => {}}
    />
  );
  await using screen = await render(block(1));
  await userEvent.click(screen.getByRole("button", { name: "Show this run" }));
  await expect.element(screen.getByText("Progress line 0")).toBeVisible();
  const scroller = () => screen.container.querySelector<HTMLElement>(".messages-timeline-scroll")!;
  // A short run leaves no empty space under it.
  await expect.poll(() => scroller().clientHeight).toBeLessThan(200);
  expect(scroller().scrollHeight).toBe(scroller().clientHeight);

  await screen.rerender(block(40));
  await expect.poll(() => scroller().clientHeight).toBe(384);
  expect(scroller().scrollHeight).toBeGreaterThan(384);
});

it("opens a run's work without another click, and lets it fold again", async () => {
  await page.viewport(1400, 900);
  await using screen = await render(
    <RoomRunBlock
      environmentId={EnvironmentId.make("environment-test")}
      entry={entry}
      projection={{
        ...makeThreadProjectionFixture(),
        runs: [run],
        visibleTurnItems: runItems([
          { type: "command_execution", input: "curl https://api.example.com/jet" },
          { type: "command_execution", input: "curl https://api.example.com/jet/score" },
          { type: "assistant_message", text: "Checked the scores" },
          { type: "assistant_message", text: "Reply" },
        ]),
      }}
      speaker={speaker}
      renderPost={() => null}
      onMention={() => {}}
      onShowBeside={() => {}}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Show this run" }));
  const command = screen.getByText("curl https://api.example.com/jet/score");
  await expect.element(command).toBeVisible();
  // Both commands show, so the group they form opened too.
  await expect
    .element(screen.getByText("curl https://api.example.com/jet", { exact: true }))
    .toBeVisible();
  const fold = screen.getByRole("button", { name: /^Worked for/ });
  await expect.element(fold).toHaveAttribute("aria-expanded", "true");
  await fold.click();
  await expect.element(command).not.toBeInTheDocument();
  await expect.element(fold).toHaveAttribute("aria-expanded", "false");
});

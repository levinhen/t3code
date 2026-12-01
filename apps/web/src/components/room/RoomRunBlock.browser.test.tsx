import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  EnvironmentId,
  MessageId,
  NodeId,
  type OrchestrationV2Run,
  ProviderInstanceId,
  RunId,
  ThreadId,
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
      }}
      onMention={undefined}
      renderPost={() => null}
      onShowBeside={() => {}}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Show this run" }));
  await expect
    .element(screen.getByText("Only you see this run; other members see only room messages."))
    .toBeVisible();
});

import {
  EnvironmentId,
  MessageId,
  type OrchestrationV2Run,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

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
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Show this run" }));
  await expect
    .element(screen.getByText("Only you see this run; other members see only room messages."))
    .toBeVisible();
});

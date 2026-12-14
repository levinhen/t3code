import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  type OrchestrationV2NextStep,
  ProjectId,
  TaskGroupId,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { NextStepsCard, nextStepForTab } from "./NextStepsCard";

const newThread = vi.fn(async () => null);
vi.mock(import("~/hooks/useHandleNewThread"), async (original) => ({
  ...(await original()),
  useNewThreadHandler: () => newThread,
}));

const environmentId = EnvironmentId.make("environment-next-steps");
const projectId = ProjectId.make("project-next-steps");
const taskGroupId = TaskGroupId.make("task-group-next-steps");

function Card(props: {
  readonly steps: ReadonlyArray<OrchestrationV2NextStep>;
  readonly onSend?: (prompt: string) => void;
  readonly onDismiss?: () => void;
  readonly onActivity?: (activity: string, step?: number) => void;
}) {
  return (
    <NextStepsCard
      steps={props.steps}
      environmentId={environmentId}
      projectId={projectId}
      taskGroupId={taskGroupId}
      onSend={props.onSend ?? vi.fn()}
      onDismiss={props.onDismiss ?? vi.fn()}
      onActivity={props.onActivity ?? vi.fn()}
    />
  );
}

it("sends a step on click, opens a new thread with a new-thread step, and logs each", async () => {
  newThread.mockClear();
  const onSend = vi.fn();
  const onDismiss = vi.fn();
  const onActivity = vi.fn();
  await using _screen = await render(
    <Card
      steps={[
        { prompt: "做吧", newThread: false },
        { prompt: "查一下其他地方的百分比", newThread: true },
      ]}
      onSend={onSend}
      onDismiss={onDismiss}
      onActivity={onActivity}
    />,
  );

  await page.getByRole("button", { name: "Send: 做吧" }).click();
  expect(onSend).toHaveBeenCalledWith("做吧");
  expect(newThread).not.toHaveBeenCalled();

  await page.getByRole("button", { name: "Start in a new thread: 查一下其他地方的百分比" }).click();
  expect(newThread).toHaveBeenCalledWith(scopeProjectRef(environmentId, projectId), {
    prompt: "查一下其他地方的百分比",
    taskGroupId,
  });
  expect(onDismiss).toHaveBeenCalledOnce();
  expect(onSend).toHaveBeenCalledOnce();
  expect(onActivity.mock.calls).toEqual([["shown"], ["sent", 0], ["new_thread", 1]]);
});

it("dismisses from its close button", async () => {
  const onDismiss = vi.fn();
  await using _screen = await render(
    <Card steps={[{ prompt: "跑一下测试", newThread: false }]} onDismiss={onDismiss} />,
  );

  await page.getByRole("button", { name: "Dismiss suggested next steps" }).click();
  expect(onDismiss).toHaveBeenCalledOnce();
});

it("puts the Tab hint on the first step that continues the thread", async () => {
  const steps = [
    { prompt: "单独排查", newThread: true },
    { prompt: "跑一下测试", newThread: false },
  ];
  await using screen = await render(<Card steps={steps} />);

  const rows = screen.container.querySelectorAll("[data-next-step]");
  expect([...rows].map((row) => row.textContent?.includes("Tab"))).toEqual([false, true]);
  expect(nextStepForTab(steps)).toBe("跑一下测试");
  expect(nextStepForTab([{ prompt: "单独排查", newThread: true }])).toBeNull();
});

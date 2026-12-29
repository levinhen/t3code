import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, TaskGroupId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2NextStep } from "@t3tools/contracts/orchestrationV2";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { NextStepsCard, filledStepIndex, tabStepIndex } from "./NextStepsCard";

const newThread = vi.fn(async () => null);
vi.mock(import("~/hooks/useHandleNewThread"), async (original) => ({
  ...(await original()),
  useNewThreadHandler: () => newThread,
}));
const addToBacklog = vi.fn(async () => true);
vi.mock(import("../status/StatusBacklog"), async (original) => ({
  ...(await original()),
  useBacklogActions: () => ({
    add: addToBacklog,
    remove: vi.fn(),
    start: vi.fn(),
    setReminder: vi.fn(),
  }),
}));

const environmentId = EnvironmentId.make("environment-next-steps");
const projectId = ProjectId.make("project-next-steps");
const taskGroupId = TaskGroupId.make("task-group-next-steps");
const threadId = ThreadId.make("thread-next-steps");

function Card(props: {
  readonly steps: ReadonlyArray<OrchestrationV2NextStep>;
  readonly draft?: string;
  readonly onSend?: (prompt: string) => void;
  readonly onFill?: (text: string) => void;
  readonly onQueue?: (prompts: ReadonlyArray<string>) => Promise<boolean>;
  readonly onDismiss?: () => void;
  readonly onActivity?: (activity: string, step?: number) => void;
}) {
  const draft = props.draft ?? "";
  return (
    <NextStepsCard
      steps={props.steps}
      filledIndex={filledStepIndex(props.steps, draft)}
      tabIndex={tabStepIndex(props.steps, draft)}
      environmentId={environmentId}
      threadId={threadId}
      projectId={projectId}
      taskGroupId={taskGroupId}
      onSend={props.onSend ?? vi.fn()}
      onFill={props.onFill ?? vi.fn()}
      onQueue={props.onQueue ?? vi.fn(async () => true)}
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

it("saves a step to To start, then closes the card", async () => {
  addToBacklog.mockClear();
  const onDismiss = vi.fn();
  const onActivity = vi.fn();
  await using _screen = await render(
    <Card
      steps={[
        { prompt: "做吧", newThread: false },
        { prompt: "下周把导出改成 CSV", newThread: true },
      ]}
      onDismiss={onDismiss}
      onActivity={onActivity}
    />,
  );

  await page.getByRole("button", { name: "Save to To start: 下周把导出改成 CSV" }).click();
  await vi.waitFor(() => expect(onDismiss).toHaveBeenCalledOnce());
  expect(addToBacklog).toHaveBeenCalledWith(environmentId, {
    text: "下周把导出改成 CSV",
    projectId,
    taskGroupId,
    sourceThreadId: threadId,
  });
  expect(onActivity.mock.calls).toEqual([["shown"], ["later", 1]]);
});

it("fills picked steps into the composer in the order they were ticked", async () => {
  const onSend = vi.fn();
  const onFill = vi.fn();
  const onActivity = vi.fn();
  await using screen = await render(
    <Card
      steps={[
        { prompt: "做吧", newThread: false },
        { prompt: "跑一下测试", newThread: false },
        { prompt: "单独排查", newThread: true },
      ]}
      onSend={onSend}
      onFill={onFill}
      onActivity={onActivity}
    />,
  );

  // A new-thread step has nothing to tick.
  expect(screen.container.querySelectorAll('[role="checkbox"]')).toHaveLength(2);
  await page.getByRole("checkbox", { name: "Pick: 跑一下测试" }).click();
  // While any step is ticked, clicking a row ticks it instead of sending it.
  await page.getByRole("button", { name: "Pick: 做吧" }).click();
  await expect.element(page.getByText("2 selected")).toBeVisible();
  await page.getByRole("button", { name: "Fill in" }).click();

  expect(onFill.mock.calls).toEqual([["1. 跑一下测试\n2. 做吧"]]);
  expect(onSend).not.toHaveBeenCalled();
  expect(onActivity.mock.calls).toEqual([["shown"], ["filled", 1], ["filled", 0]]);
});

it("queues picked steps in order, and unticking a step leaves it out", async () => {
  const onQueue = vi.fn(async () => true);
  const onActivity = vi.fn();
  await using _screen = await render(
    <Card
      steps={[
        { prompt: "做吧", newThread: false },
        { prompt: "跑一下测试", newThread: false },
        { prompt: "部署", newThread: false },
      ]}
      onQueue={onQueue}
      onActivity={onActivity}
    />,
  );

  await page.getByRole("checkbox", { name: "Pick: 部署" }).click();
  await page.getByRole("checkbox", { name: "Pick: 做吧" }).click();
  await page.getByRole("checkbox", { name: "Pick: 跑一下测试" }).click();
  await page.getByRole("checkbox", { name: "Pick: 做吧" }).click();
  await page.getByRole("button", { name: "Queue in order" }).click();

  expect(onQueue.mock.calls).toEqual([[["部署", "跑一下测试"]]]);
  expect(onActivity.mock.calls).toEqual([["shown"], ["queued", 2], ["queued", 1]]);
});

it("moves the Tab hint to the next step while the draft holds one unedited", async () => {
  const steps = [
    { prompt: "单独排查", newThread: true },
    { prompt: "跑一下测试", newThread: false },
    { prompt: "部署", newThread: false },
  ];
  await using screen = await render(<Card steps={steps} draft="跑一下测试" />);

  const rows = [...screen.container.querySelectorAll("[data-next-step]")];
  expect(rows.map((row) => row.textContent?.includes("Tab"))).toEqual([false, false, true]);
  expect(rows.map((row) => row.hasAttribute("data-filled"))).toEqual([false, true, false]);
});

it("cycles Tab through the steps that continue the thread", () => {
  const steps = [
    { prompt: "单独排查", newThread: true },
    { prompt: "跑一下测试", newThread: false },
    { prompt: "部署", newThread: false },
  ];
  expect(tabStepIndex(steps, "")).toBe(1);
  expect(tabStepIndex(steps, "跑一下测试")).toBe(2);
  expect(tabStepIndex(steps, "部署")).toBe(1);
  expect(tabStepIndex(steps, "部署一下")).toBe(-1);
  expect(tabStepIndex(steps, "单独排查")).toBe(-1);
  expect(tabStepIndex([{ prompt: "单独排查", newThread: true }], "")).toBe(-1);
  expect(tabStepIndex([{ prompt: "做吧", newThread: false }], "做吧")).toBe(-1);
});

import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  type OrchestrationV2NextStep,
  ProjectId,
  TaskGroupId,
  ThreadId,
} from "@t3tools/contracts";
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
  useBacklogActions: () => ({ add: addToBacklog, remove: vi.fn(), start: vi.fn() }),
}));

const environmentId = EnvironmentId.make("environment-next-steps");
const projectId = ProjectId.make("project-next-steps");
const taskGroupId = TaskGroupId.make("task-group-next-steps");
const threadId = ThreadId.make("thread-next-steps");

function Card(props: {
  readonly steps: ReadonlyArray<OrchestrationV2NextStep>;
  readonly draft?: string;
  readonly onSend?: (prompt: string) => void;
  readonly onEdit?: (prompt: string) => void;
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
      onEdit={props.onEdit ?? vi.fn()}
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

it("puts a step in the composer from its edit button or an Option-click", async () => {
  const onSend = vi.fn();
  const onEdit = vi.fn();
  const onActivity = vi.fn();
  await using _screen = await render(
    <Card
      steps={[
        { prompt: "做吧", newThread: false },
        { prompt: "跑一下测试", newThread: false },
      ]}
      onSend={onSend}
      onEdit={onEdit}
      onActivity={onActivity}
    />,
  );

  await page.getByRole("button", { name: "Edit before sending: 跑一下测试" }).click();
  await page.getByRole("button", { name: "Send: 做吧" }).click({ modifiers: ["Alt"] });
  expect(onEdit.mock.calls).toEqual([["跑一下测试"], ["做吧"]]);
  expect(onSend).not.toHaveBeenCalled();
  expect(onActivity.mock.calls).toEqual([["shown"], ["edit", 1], ["edit", 0]]);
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

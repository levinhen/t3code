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
import { ComposerBannerStack } from "./ComposerBannerStack";
import { nextStepForTab, useNextStepsBannerItems } from "./NextStepsCard";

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
  readonly onSend: (prompt: string) => void;
  readonly onDismiss: () => void;
}) {
  const items = useNextStepsBannerItems({
    steps: props.steps,
    environmentId,
    projectId,
    taskGroupId,
    onSend: props.onSend,
    onDismiss: props.onDismiss,
  });
  return <ComposerBannerStack items={items} />;
}

it("sends a step on click, and opens a new thread with a new-thread step", async () => {
  newThread.mockClear();
  const onSend = vi.fn();
  const onDismiss = vi.fn();
  await using _screen = await render(
    <Card
      steps={[
        { prompt: "做吧", newThread: false },
        { prompt: "查一下其他地方的百分比", newThread: true },
      ]}
      onSend={onSend}
      onDismiss={onDismiss}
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
});

it("puts the Tab hint on the first step that continues the thread", async () => {
  const steps = [
    { prompt: "单独排查", newThread: true },
    { prompt: "跑一下测试", newThread: false },
  ];
  await using screen = await render(<Card steps={steps} onSend={vi.fn()} onDismiss={vi.fn()} />);

  const rows = screen.container.querySelectorAll("[data-next-step]");
  expect([...rows].map((row) => row.textContent?.includes("Tab"))).toEqual([false, true]);
  expect(nextStepForTab(steps)).toBe("跑一下测试");
  expect(nextStepForTab([{ prompt: "单独排查", newThread: true }])).toBeNull();
});

it("shows nothing without steps", async () => {
  await using screen = await render(<Card steps={[]} onSend={vi.fn()} onDismiss={vi.fn()} />);

  expect(screen.container.textContent).toBe("");
});

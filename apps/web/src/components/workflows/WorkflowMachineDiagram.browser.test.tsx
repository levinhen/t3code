import type { WorkflowMachine, WorkflowMachineState } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { WorkflowMachineDiagram } from "./WorkflowMachineDiagram";

const fetchState: WorkflowMachineState = {
  type: "state",
  kind: "step",
  name: "fetch",
  match: "fetch",
  line: 3,
};
const fixState: WorkflowMachineState = {
  type: "state",
  kind: "agent",
  name: "fix",
  match: "fix",
  line: 5,
};
const machine: WorkflowMachine = {
  workflow: "nightly",
  version: 1,
  line: 2,
  body: [
    fetchState,
    {
      type: "branch",
      line: 4,
      arms: [
        {
          label: "!changed",
          body: [{ type: "end", line: 4, outcome: "skip", detail: "nothing new" }],
        },
      ],
    },
    fixState,
  ],
};

it("draws every state of a workflow, each one picking its state", async () => {
  const onState = vi.fn();
  await using screen = await render(<WorkflowMachineDiagram machine={machine} onState={onState} />);

  const states = screen.getByRole("group", { name: "States of nightly" });
  await expect.element(states.getByRole("button", { name: "fetch" })).toBeVisible();
  await expect.element(states.getByText("!changed")).toBeVisible();

  await states.getByRole("button", { name: "fix" }).click();
  expect(onState).toHaveBeenCalledWith(fixState, null);
});

it("in a run, only the states that ran can be picked", async () => {
  const onState = vi.fn();
  const ran = { tone: "done", steps: [] } as const;
  await using screen = await render(
    <WorkflowMachineDiagram
      machine={machine}
      progress={new Map([[fetchState, ran]])}
      onState={onState}
    />,
  );

  const states = screen.getByRole("group", { name: "States of nightly" });
  await expect.element(states.getByText("fix")).toBeVisible();
  expect(states.getByRole("button", { name: "fix" }).elements()).toHaveLength(0);

  await states.getByRole("button", { name: "fetch" }).click();
  expect(onState).toHaveBeenCalledWith(fetchState, ran);
});

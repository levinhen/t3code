import type { WorkflowMachine, WorkflowMachineState } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import WorkflowCanvas from "./WorkflowCanvas";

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
  label: "Repair it",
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
        { label: null, body: [] },
      ],
    },
    fixState,
  ],
};

it("draws a workflow's states as nodes, by their label if they have one, that show their line in the file", async () => {
  const onLine = vi.fn();
  await using screen = await render(<WorkflowCanvas machine={machine} onLine={onLine} />);

  const states = screen.getByRole("group", { name: "States of nightly" });
  await expect.element(states.getByRole("button", { name: /^fetch / })).toBeVisible();
  await expect.element(states.getByText("!changed")).toBeVisible();

  await expect.element(states.getByText("Repair it")).toBeVisible();
  await states.getByRole("button", { name: /^Repair it · fix / }).click();
  expect(onLine).toHaveBeenLastCalledWith(5);
  await states.getByRole("button", { name: /Condition/ }).click();
  expect(onLine).toHaveBeenLastCalledWith(4);
});

it("in a run, only the states that ran can be picked", async () => {
  const onState = vi.fn();
  const ran = { tone: "done", steps: [] } as const;
  await using screen = await render(
    <WorkflowCanvas machine={machine} progress={new Map([[fetchState, ran]])} onState={onState} />,
  );

  const states = screen.getByRole("group", { name: "States of nightly" });
  await expect.element(states.getByText("Repair it")).toBeVisible();
  expect(states.getByRole("button", { name: /^Repair it / }).elements()).toHaveLength(0);

  await states.getByRole("button", { name: /^fetch / }).click();
  expect(onState).toHaveBeenCalledWith(fetchState, ran);
});

it("opens the machine larger and closes it again", async () => {
  await using screen = await render(<WorkflowCanvas machine={machine} />);

  await screen.getByRole("button", { name: "Open larger" }).click();
  const dialog = screen.getByRole("dialog", { name: "nightly" });
  await expect.element(dialog.getByRole("button", { name: /^fetch / })).not.toBeInTheDocument();
  await expect.element(dialog.getByText("fetch")).toBeVisible();

  await dialog.getByRole("button", { name: "Close" }).click();
  await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
});

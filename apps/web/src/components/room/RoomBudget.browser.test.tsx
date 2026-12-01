import { TaskGroupId, type RoomState } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { RoomBudget } from "./RoomBudget";

const state: RoomState = {
  roomId: TaskGroupId.make("room"),
  status: "open",
  version: 4,
  lastSeq: 9,
  pausedAt: null,
  pauseReason: null,
  goalSeq: 1,
  budgetPerBatch: 8,
  batch: { seq: 1, granted: 8, used: 3 },
  readSeq: 9,
};

it("shows the round's wakes and sets the budget for later rounds", async () => {
  const onSetBudget = vi.fn(async () => true);
  await using screen = await render(
    <RoomBudget state={state} canOperate onSetBudget={onSetBudget} />,
  );
  await screen.getByRole("button", { name: "3/8 wakes" }).click();
  const summary = page.getByText(/^Members woke each other/);
  await expect.element(summary).toBeVisible();
  // Variables render inside invisible direction marks.
  expect(summary.element().textContent?.replace(/[^\x20-\x7E]/gu, "")).toContain(
    "Members woke each other 3 of 8 times since your last message.",
  );
  const save = page.getByRole("button", { name: "Save" });
  await expect.element(save).toBeDisabled();
  const input = page.getByRole("textbox", { name: "Wakes per message" });
  await userEvent.clear(input);
  await userEvent.type(input, "12");
  await userEvent.click(save);
  expect(onSetBudget).toHaveBeenCalledWith(12);
  await expect.element(page.getByText("Wake budget")).not.toBeInTheDocument();
});

it("cannot change the budget without permission to operate the room", async () => {
  await using screen = await render(
    <RoomBudget state={{ ...state, batch: null }} canOperate={false} onSetBudget={vi.fn()} />,
  );
  await screen.getByRole("button", { name: "8 wakes" }).click();
  await expect.element(page.getByRole("button", { name: "Save" })).toBeDisabled();
});

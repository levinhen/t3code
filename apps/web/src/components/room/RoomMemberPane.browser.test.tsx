import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import { RoomMemberPane } from "./RoomMemberPane";

const speaker = {
  threadId: ThreadId.make("thread-test"),
  handle: "codex",
  name: "GPT 6.2 h",
  title: "Fix the build",
  provider: undefined,
  tone: 0,
};

it("shows a member's thread beside the room until it is closed", async () => {
  await page.viewport(1400, 900);
  const onClose = vi.fn();
  await using screen = await render(
    <RoomMemberPane
      environmentId={EnvironmentId.make("environment-test")}
      speaker={speaker}
      projection={makeThreadProjectionFixture()}
      onClose={onClose}
    />,
  );
  await expect
    .element(screen.getByRole("complementary", { name: "GPT 6.2 h's thread" }))
    .toBeVisible();
  await expect.element(screen.getByText("Fix the build")).toBeVisible();
  await expect.element(screen.getByRole("link", { name: "Open thread" })).toBeVisible();
  await screen.getByRole("button", { name: "Close the member's thread" }).click();
  expect(onClose).toHaveBeenCalledOnce();
});

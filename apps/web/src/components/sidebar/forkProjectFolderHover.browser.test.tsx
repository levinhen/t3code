import "~/index.css";
import "~/sidebarRowHover.css";

import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { makeThreadFixture } from "../../test-fixtures";
import { SidebarProjectFolderHeader } from "./SidebarProjectFolderHeader";

const environmentId = EnvironmentId.make("local");
const project = (overrides: Partial<SidebarProjectSnapshot>) =>
  ({
    environmentId,
    id: ProjectId.make("web"),
    projectKey: "web",
    displayName: "a repository with a name longer than the sidebar",
    workspaceRoot: "/repo/web",
    memberProjects: [],
    pinned: false,
    archived: false,
    ...overrides,
  }) as unknown as SidebarProjectSnapshot;

const opacity = (element: Element) => Number(getComputedStyle(element).opacity);
const box = (element: Element) => {
  const { left, top, width } = element.getBoundingClientRect();
  return { left, top, width };
};

describe("a project folder header under the pointer", () => {
  it.each([
    { name: "a long name", pinned: false, count: 0 },
    { name: "a pin", pinned: true, count: 0 },
    { name: "a pin and a count", pinned: true, count: 1 },
  ])("fades its button in over $name without moving the line", async (scenario) => {
    const noop = () => {};
    const hiddenThreads = Array.from({ length: scenario.count }, () => makeThreadFixture({}));
    await using screen = await render(
      <ul className="w-52">
        <SidebarProjectFolderHeader
          group={project({ pinned: scenario.pinned })}
          collapsed={scenario.count > 0}
          hiddenThreads={hiddenThreads}
          onDragProject={undefined}
          draggedProject={undefined}
          onDropProject={noop}
          onToggle={noop}
          onNewThread={noop}
          onContextMenu={noop}
        />
      </ul>,
    );
    const item = screen.container.querySelector("li")!;
    const header = item.querySelector<HTMLElement>("[data-project-folder]")!;
    const action = item.querySelector<HTMLElement>("[data-sidebar-action-for]")!;
    const shell = action.parentElement!;
    const line = [...header.querySelectorAll("*")];
    const rest = line.map(box);
    expect(opacity(shell)).toBe(0);

    const freezeAt = (ms: number) => {
      for (const animation of item.getAnimations({ subtree: true })) {
        animation.pause();
        animation.currentTime = ms;
      }
    };
    // Reads every frame of the fade from transitions frozen as they start.
    item.addEventListener("transitionrun", () => freezeAt(0));
    await userEvent.hover(header);
    await vi.waitFor(() => expect(shell.getAnimations()[0]?.playState).toBe("paused"));
    for (let ms = 0; ms <= 180; ms += 20) {
      freezeAt(ms);
      expect(line.map(box), `moved at ${ms}ms`).toEqual(rest);
    }
    for (const animation of item.getAnimations({ subtree: true })) animation.finish();
    await vi.waitFor(() => expect(opacity(shell)).toBe(1));

    // Whatever the button's icon lies over is gone, and what it clears stays.
    const icon = action.querySelector("svg")!.getBoundingClientRect();
    const [title, pin] = [header.children[1]!, header.querySelector('[role="img"]')];
    const count = header.querySelector(".tabular-nums");
    if (count) expect(opacity(count)).toBe(0);
    if (pin) {
      const covered = pin.getBoundingClientRect().right > icon.left;
      expect(opacity(pin)).toBe(covered ? 0 : 1);
    }
    if (title.getBoundingClientRect().right > icon.left) {
      expect(getComputedStyle(title).maskImage).toContain("rgba(0, 0, 0, 0)");
    }
    expect(line.map(box)).toEqual(rest);
  });
});

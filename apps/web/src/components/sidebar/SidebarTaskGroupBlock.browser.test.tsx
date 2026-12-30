import "~/index.css";
import "~/sidebarRowHover.css";

import { EnvironmentId, TaskGroupId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import type { EnvironmentTaskGroupShell } from "../../state/taskGroups";
import { makeThreadFixture } from "../../test-fixtures";
import { markSidebarRowExit } from "./forkSidebarRowExit";
import { SidebarTaskGroupBlock, SidebarTaskGroupRegion } from "./SidebarTaskGroupBlock";

const group = (id: string, overrides: Partial<EnvironmentTaskGroupShell> = {}) =>
  ({
    id: TaskGroupId.make(id),
    environmentId: EnvironmentId.make("local"),
    title: id,
    hasCustomTitle: true,
    color: "blue",
    pinnedAt: null,
    pinOrderKey: null,
    archivedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  }) as EnvironmentTaskGroupShell;

const row = (id: string) => (
  <li key={id} data-thread-item={id} className="h-9 list-none px-2 text-sm">
    <div data-sidebar-row={id}>{id}</div>
  </li>
);

interface GroupSpec {
  readonly group: EnvironmentTaskGroupShell;
  readonly open?: readonly string[];
  readonly settled?: readonly string[];
  /** The thread on screen, which a closed group keeps showing. */
  readonly active?: string;
  readonly settledExpanded?: boolean;
}

/** The region as the sidebar feeds it: a closed group lists only the thread on screen. */
function Groups(props: {
  readonly specs: readonly GroupSpec[];
  readonly dragging?: boolean;
  readonly dropTarget?: string;
}) {
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [folds, setFolds] = useState<ReadonlySet<string>>(
    () => new Set(props.specs.filter((spec) => spec.settledExpanded).map((spec) => spec.group.id)),
  );
  const flip = (keys: ReadonlySet<string>, key: string) => {
    const next = new Set(keys);
    if (!next.delete(key)) next.add(key);
    return next;
  };
  const noop = () => {};
  return (
    <ul className="m-0 w-52 list-none p-0">
      <SidebarTaskGroupRegion
        marker="task-groups"
        toggleKey={`${[...closed].join()}|${[...folds].join()}`}
        dragging={props.dragging === true}
      >
        {props.specs.map((spec) => {
          const key = spec.group.id;
          const collapsed = closed.has(key);
          const { open = [], settled = [], active } = spec;
          const shown = (ids: readonly string[], all: boolean) =>
            ids.filter((id) => all || id === active);
          const members = [...open, ...settled];
          return (
            <SidebarTaskGroupBlock
              key={key}
              groupKey={key}
              group={spec.group}
              collapsed={collapsed}
              memberCount={members.length}
              snoozedUntil={null}
              hiddenThreads={
                collapsed
                  ? members
                      .filter((id) => id !== active)
                      .map((id) => makeThreadFixture({ id: ThreadId.make(id) }))
                  : []
              }
              canOperate
              canStartThread
              isDropTarget={props.dropTarget === key}
              acceptsDrag={props.dragging === true}
              isRenaming={false}
              isRegenerating={false}
              settledCount={settled.length}
              settledExpanded={folds.has(key)}
              memberRows={(collapsed ? shown(members, false) : open).map(row)}
              settledRows={collapsed ? [] : shown(settled, folds.has(key)).map(row)}
              onToggle={() => setClosed((keys) => flip(keys, key))}
              onToggleSettled={() => setFolds((keys) => flip(keys, key))}
              onNewThread={noop}
              onStartRename={noop}
              onCommitRename={noop}
              onCancelRename={noop}
              onRegenerateName={noop}
              onContextMenu={noop}
            />
          );
        })}
      </SidebarTaskGroupRegion>
    </ul>
  );
}

const box = (element: Element) => {
  const { left, top, width, height } = element.getBoundingClientRect();
  return { left, top, width, height };
};
const opacity = (element: Element) => Number(getComputedStyle(element).opacity);
/** Freezes every running animation at `ms`, so a frame can be read however slow the runner is. */
const freezeAt = (root: Element, ms: number) => {
  for (const animation of root.getAnimations({ subtree: true })) {
    animation.pause();
    animation.currentTime = ms;
  }
};
const finish = (root: Element) => {
  for (const animation of root.getAnimations({ subtree: true })) animation.finish();
};
const header = (container: HTMLElement, key: string) =>
  container.querySelector<HTMLElement>(`[data-sidebar-row="task-group:${key}"]`)!;
const liveRow = (container: HTMLElement, id: string) =>
  container.querySelector<HTMLElement>(`[data-thread-item="${id}"]`);
const ghosts = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLElement>("[data-task-group] > [inert]"),
];
const ghostNamed = (container: HTMLElement, text: string) =>
  ghosts(container).find((ghost) => ghost.textContent === text)!;

describe("a task group header under the pointer", () => {
  it("fades its buttons in over the count without moving the title, the pin, or the dot", async () => {
    const long = group("cloud agent model refusals and their retries", {
      pinnedAt: "2026-01-01T00:00:00.000Z",
      room: { status: "open", unread: true },
    });
    await using screen = await render(<Groups specs={[{ group: long, open: ["a"] }]} />);
    const block = screen.container.querySelector<HTMLElement>("[data-task-group]")!;
    const button = header(screen.container, long.id);
    const count = [...button.children].at(-1)!;
    const actions = block.querySelector<HTMLElement>(
      '[aria-label="Task group actions"]',
    )!.parentElement!;
    const fixed = [...button.querySelectorAll("*")];
    const rest = fixed.map(box);
    expect(opacity(count)).toBe(1);
    expect(opacity(actions)).toBe(0);

    // Reads every frame of the hover from a transition frozen as it starts.
    block.addEventListener("transitionrun", () => freezeAt(block, 0));
    await userEvent.hover(button);
    await vi.waitFor(() => expect(actions.getAnimations()[0]?.playState).toBe("paused"));
    for (let ms = 0; ms <= 180; ms += 20) {
      freezeAt(block, ms);
      expect(Math.min(opacity(count), opacity(actions)), `both visible at ${ms}ms`).toBeLessThan(
        0.15,
      );
      expect(fixed.map(box), `moved at ${ms}ms`).toEqual(rest);
    }
    finish(block);
    await vi.waitFor(() => expect(opacity(actions)).toBe(1));
    expect(opacity(count)).toBe(0);

    const dot = screen.getByText(/new on the notice board/).element().parentElement!;
    const pin = button.querySelector(".lucide-pin")!;
    for (const part of [pin, dot]) {
      const rect = part.getBoundingClientRect();
      expect(rect.right).toBeLessThanOrEqual(actions.getBoundingClientRect().left);
      expect(
        button.contains(
          document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
        ),
      ).toBe(true);
    }
    for (const control of actions.querySelectorAll("button")) {
      const rect = control.getBoundingClientRect();
      expect(
        control.contains(
          document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
        ),
      ).toBe(true);
    }
    expect(fixed.map(box)).toEqual(rest);
  });
});

describe("a task group opening and closing", () => {
  const specs = [
    { group: group("first"), open: ["a", "b", "c"], settled: ["d"] },
    { group: group("second"), open: ["e"] },
  ];

  it("fades its rows in place while the group below slides up", async () => {
    await using screen = await render(<Groups specs={specs} />);
    const { container } = screen;
    const rowBefore = box(liveRow(container, "b")!);
    const belowBefore = box(header(container, "second"));

    header(container, "first").click();
    await vi.waitFor(() => expect(ghosts(container).length).toBeGreaterThan(0));
    freezeAt(container, 0);
    expect(box(ghostNamed(container, "b"))).toEqual(rowBefore);
    expect(opacity(ghostNamed(container, "b"))).toBe(1);
    expect(box(header(container, "second")).top).toBeCloseTo(belowBefore.top, 0);

    freezeAt(container, 75);
    expect(opacity(ghostNamed(container, "b"))).toBeGreaterThan(0);
    expect(opacity(ghostNamed(container, "b"))).toBeLessThan(1);
    const halfway = box(header(container, "second")).top;
    expect(halfway).toBeLessThan(belowBefore.top);

    finish(container);
    await vi.waitFor(() => expect(ghosts(container)).toEqual([]));
    expect(box(header(container, "second")).top).toBeLessThan(halfway);
    expect(liveRow(container, "b")).toBeNull();
  });

  it("turns around from what is on screen when clicked again halfway, both ways", async () => {
    await using screen = await render(<Groups specs={specs} />);
    const { container } = screen;
    const openTop = box(header(container, "second")).top;

    header(container, "first").click();
    await vi.waitFor(() => expect(ghosts(container).length).toBeGreaterThan(0));
    freezeAt(container, 60);
    const closing = {
      opacity: opacity(ghostNamed(container, "b")),
      top: box(header(container, "second")).top,
    };
    header(container, "first").click();
    await vi.waitFor(() => expect(liveRow(container, "b")).not.toBeNull());
    freezeAt(container, 0);
    expect(ghosts(container)).toEqual([]);
    expect(opacity(liveRow(container, "b")!)).toBeCloseTo(closing.opacity, 2);
    expect(box(header(container, "second")).top).toBeCloseTo(closing.top, 0);

    freezeAt(container, 60);
    const opening = {
      opacity: opacity(liveRow(container, "b")!),
      top: box(header(container, "second")).top,
    };
    header(container, "first").click();
    await vi.waitFor(() => expect(liveRow(container, "b")).toBeNull());
    freezeAt(container, 0);
    expect(opacity(ghostNamed(container, "b"))).toBeCloseTo(opening.opacity, 2);
    expect(box(header(container, "second")).top).toBeCloseTo(opening.top, 0);

    header(container, "first").click();
    await vi.waitFor(() => expect(liveRow(container, "b")).not.toBeNull());
    finish(container);
    await vi.waitFor(() => expect(container.getAnimations({ subtree: true })).toEqual([]));
    expect(ghosts(container)).toEqual([]);
    expect(box(header(container, "second")).top).toBeCloseTo(openTop, 0);
  });

  it("slides the open thread to its place in the closed group", async () => {
    await using screen = await render(
      <Groups specs={[{ group: group("first"), open: ["a", "b", "c"], active: "c" }]} />,
    );
    const { container } = screen;
    const before = box(liveRow(container, "c")!).top;
    header(container, "first").click();
    await vi.waitFor(() => expect(liveRow(container, "a")).toBeNull());
    freezeAt(container, 0);
    expect(box(liveRow(container, "c")!).top).toBeCloseTo(before, 0);
    expect(opacity(liveRow(container, "c")!)).toBe(1);
    finish(container);
    expect(box(liveRow(container, "c")!).top).toBeLessThan(before);
  });

  it("folds its Settled threads the same way", async () => {
    await using screen = await render(
      <Groups
        specs={[
          { group: group("first"), open: ["a"], settled: ["d", "e"], settledExpanded: true },
          { group: group("second") },
        ]}
      />,
    );
    const { container } = screen;
    const before = box(liveRow(container, "e")!);
    const below = box(header(container, "second")).top;
    header(container, "first:settled").click();
    await vi.waitFor(() => expect(ghosts(container)).toHaveLength(2));
    freezeAt(container, 0);
    expect(box(ghostNamed(container, "e"))).toEqual(before);
    expect(box(header(container, "second")).top).toBeCloseTo(below, 0);
    finish(container);
    await vi.waitFor(() => expect(ghosts(container)).toEqual([]));
  });

  it("changes at once when a thread leaves on its own, and keeps the Delete exit", async () => {
    await using screen = await render(<Groups specs={specs} />);
    const { container } = screen;
    const without = (id: string) =>
      specs.map((spec) => ({ ...spec, open: spec.open.filter((other) => other !== id) }));

    await screen.rerender(<Groups specs={without("a")} />);
    expect(liveRow(container, "a")).toBeNull();
    expect(container.getAnimations({ subtree: true })).toEqual([]);

    await screen.rerender(<Groups specs={specs} />);
    markSidebarRowExit("b", "delete");
    await screen.rerender(<Groups specs={without("b")} />);
    const clone = container.querySelector<HTMLElement>("[data-task-group-rows] > [inert]")!;
    expect((clone.getAnimations()[0]!.effect as KeyframeEffect).getTiming().duration).toBe(300);
    const below = liveRow(container, "c")!.getAnimations()[0]!.effect!.getTiming();
    expect(below.delay).toBeGreaterThan(0);
  });
});

describe("a task group with no threads", () => {
  const empty = [{ group: group("empty") }, { group: group("next"), open: ["a"] }];
  const block = (container: HTMLElement) =>
    container.querySelector<HTMLElement>('[data-task-group="empty"]')!;

  it("is only its header, and shows where to drop without moving the list", async () => {
    await using screen = await render(<Groups specs={empty} />);
    const { container } = screen;
    const rest = box(block(container));
    const below = box(header(container, "next"));
    expect(rest.height).toBe(box(header(container, "empty")).height);
    expect(block(container).querySelector("[data-task-group-piece]")).toBeNull();
    await expect.element(page.getByText("Drag threads here")).not.toBeInTheDocument();
    expect(getComputedStyle(block(container)).outlineStyle).toBe("none");

    await screen.rerender(<Groups specs={empty} dragging />);
    expect(getComputedStyle(block(container)).outlineStyle).toBe("dashed");
    expect(
      getComputedStyle(container.querySelector('[data-task-group="next"]')!).outlineStyle,
    ).toBe("none");
    expect(box(block(container))).toEqual(rest);
    expect(box(header(container, "next"))).toEqual(below);

    await screen.rerender(<Groups specs={empty} dragging dropTarget="empty" />);
    await expect.element(screen.getByText("Add here")).toBeVisible();
    expect(getComputedStyle(block(container)).outlineStyle).toBe("none");
    expect(box(block(container))).toEqual(rest);
  });
});

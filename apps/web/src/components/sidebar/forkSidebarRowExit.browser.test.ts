import { describe, expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import { createSidebarListMotion } from "../Sidebar.motion";
import { markSidebarRowExit } from "./forkSidebarRowExit";

function createList(container: HTMLElement) {
  const list = document.createElement("ul");
  list.style.cssText = "position: relative; margin: 0; padding: 0; list-style: none";
  const rows = ["a", "b", "c"].map((key) => {
    const row = document.createElement("li");
    row.dataset.threadItem = `env:${key}`;
    row.style.height = "36px";
    row.innerHTML = `<div data-sidebar-row="env:${key}">${key}</div>`;
    list.append(row);
    return row;
  });
  const shelf = document.createElement("li");
  shelf.innerHTML =
    '<button data-sidebar-row="shelf:settled">Settled <span data-shelf-count>1</span></button>';
  list.append(shelf);
  container.append(list);
  const motion = createSidebarListMotion(list);
  motion.update(false);
  const removeAndExit = (row: HTMLElement) => {
    row.remove();
    motion.update(true);
    const clone = list.lastElementChild as HTMLElement;
    const keyframes = clone.getAnimations()[0]!.effect as KeyframeEffect;
    return { clone, last: keyframes.getKeyframes().at(-1)! };
  };
  return { list, rows, motion, removeAndExit };
}

describe("sidebar row exits", () => {
  it("slides a deleted row out to the side and keeps the plain fade for other removals", async () => {
    await using screen = await render(null);
    const { rows, motion, removeAndExit } = createList(screen.container);
    using _motion = { [Symbol.dispose]: () => motion.dispose() };

    markSidebarRowExit("env:a", "delete");
    const deleted = removeAndExit(rows[0]!);
    expect(deleted.last.transform).toMatch(/^translateX\(-/);

    const removed = removeAndExit(rows[1]!);
    expect(removed.last.transform).toMatch(/^translateY\(/);
  });

  it("holds the rows below a deleted row in place while its exit plays", async () => {
    await using screen = await render(null);
    const { rows, motion, removeAndExit } = createList(screen.container);
    using _motion = { [Symbol.dispose]: () => motion.dispose() };

    markSidebarRowExit("env:a", "delete");
    removeAndExit(rows[0]!);

    const timing = rows[1]!.getAnimations()[0]!.effect!.getTiming();
    expect(timing.delay).toBeGreaterThan(0);
    expect(timing.fill).toBe("backwards");
  });

  it("sinks a settled row and bumps the Settled shelf count", async () => {
    await using screen = await render(null);
    const { list, rows, motion, removeAndExit } = createList(screen.container);
    using _motion = { [Symbol.dispose]: () => motion.dispose() };

    markSidebarRowExit("env:b", "settle");
    const settled = removeAndExit(rows[1]!);

    expect(settled.last.transform).toContain("scale(0.94)");
    expect(list.querySelector("[data-shelf-count]")!.getAnimations()).toHaveLength(1);
  });
});

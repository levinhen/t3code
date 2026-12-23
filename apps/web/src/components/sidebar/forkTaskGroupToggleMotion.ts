import { useLayoutEffect, useRef } from "react";

// The list's own row timing (Sidebar.motion.ts), so a task group folds like a project folder.
const timing = { duration: 150, easing: "ease-out" };
const PIECES =
  "[data-task-group-piece]:not([inert]), [data-task-group-rows] > li:not([inert], [data-task-group-settled])";

type Seen = {
  readonly node: HTMLElement;
  readonly groupKey: string;
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
  readonly opacity: number;
  readonly moving: boolean;
  readonly onScreen: boolean;
};

const pieceKey = (piece: HTMLElement, index: number) =>
  piece.dataset.taskGroupPiece ??
  piece.dataset.threadItem ??
  piece.dataset.subagentTreeItem ??
  `row:${index}`;

function ghostOf(seen: Seen) {
  const ghost = seen.node.cloneNode(true) as HTMLElement;
  for (const element of [ghost, ...ghost.querySelectorAll("*")]) {
    if (element.namespaceURI !== "http://www.w3.org/2000/svg") element.removeAttribute("id");
    for (const name of ["data-thread-item", "data-thread-selection-safe", "data-testid"]) {
      element.removeAttribute(name);
    }
  }
  ghost.setAttribute("aria-hidden", "true");
  ghost.inert = true;
  Object.assign(ghost.style, {
    position: "absolute",
    inset: `${seen.top}px auto auto ${seen.left}px`,
    width: `${seen.width}px`,
    height: `${seen.height}px`,
    margin: "0",
    boxSizing: "border-box",
    contentVisibility: "visible",
    transition: "none",
    pointerEvents: "none",
  });
  return ghost;
}

/**
 * Animates a task group opening or closing, and its Settled fold: rows fade, and whatever stays
 * slides. Each toggle starts from what is on screen, so a fast second click turns it around.
 */
export function createTaskGroupToggleMotion(list: HTMLUListElement) {
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const running = new Map<HTMLElement, Animation>();
  const ghosts = new Map<string, Seen>();
  let before: ReadonlyMap<string, Seen> | null = null;

  const measure = () => {
    const seen = new Map<string, Seen>();
    const viewport = (
      list.closest('[data-slot="scroll-area-viewport"]') ?? document.documentElement
    ).getBoundingClientRect();
    const add = (key: string, groupKey: string, node: HTMLElement, origin: DOMRect) => {
      const box = node.getBoundingClientRect();
      seen.set(key, {
        node,
        groupKey,
        top: box.top - origin.top,
        left: box.left - origin.left,
        width: box.width,
        height: box.height,
        opacity: Number(getComputedStyle(node).opacity),
        moving: running.has(node),
        onScreen: box.bottom > viewport.top && box.top < viewport.bottom,
      });
    };
    const origin = list.getBoundingClientRect();
    for (const group of list.querySelectorAll<HTMLElement>(":scope > [data-task-group]")) {
      const groupKey = group.dataset.taskGroup ?? "";
      const groupBox = group.getBoundingClientRect();
      add(groupKey, groupKey, group, origin);
      for (const [index, piece] of group.querySelectorAll<HTMLElement>(PIECES).entries()) {
        add(`${groupKey}\n${pieceKey(piece, index)}`, groupKey, piece, groupBox);
      }
      for (const [key, ghost] of ghosts) {
        if (ghost.groupKey === groupKey) add(key, groupKey, ghost.node, groupBox);
      }
    }
    return seen;
  };
  const animate = (node: HTMLElement, from: Keyframe, onFinish?: () => void) => {
    const animation = node.animate([{ ...from, offset: 0 }], timing);
    running.set(node, animation);
    animation.addEventListener(
      "finish",
      () => {
        if (running.get(node) === animation) running.delete(node);
        onFinish?.();
      },
      { once: true },
    );
  };
  const stop = () => {
    for (const animation of running.values()) animation.cancel();
    running.clear();
    for (const ghost of ghosts.values()) ghost.node.remove();
    ghosts.clear();
  };
  const fadeOut = (key: string, seen: Seen) => {
    const group = list.querySelector(`:scope > [data-task-group="${CSS.escape(seen.groupKey)}"]`);
    if (group === null) return;
    const node = ghostOf(seen);
    group.append(node);
    ghosts.set(key, { ...seen, node });
    // Stays at 0 until the finish event removes it, a frame after the fade ends.
    node.style.opacity = "0";
    animate(node, { opacity: seen.opacity }, () => {
      node.remove();
      ghosts.delete(key);
    });
  };
  const capture = (event: MouseEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    // Thread rows are not buttons: these are a group's header and its Settled fold.
    if (target?.closest("button[data-sidebar-row]")) before = measure();
  };
  list.addEventListener("click", capture, true);

  return {
    /** Runs after the commit of a toggle. One that no click started shows its result at once. */
    play() {
      const from = before;
      before = null;
      stop();
      if (from === null || reducedMotion.matches) return;
      const to = measure();
      for (const [key, next] of to) {
        const last = from.get(key);
        if (last === undefined) {
          if (next.onScreen) animate(next.node, { opacity: 0 });
          continue;
        }
        if (!last.onScreen && !next.onScreen) continue;
        const offset = last.top - next.top;
        // Only the coloured bar changes height; rows would squash.
        const stretch = next.node.dataset.taskGroupPiece === "bar" ? last.height / next.height : 1;
        if (Math.abs(offset) < 0.5 && stretch === 1 && !last.moving) continue;
        animate(next.node, {
          opacity: last.opacity,
          transform: `translateY(${offset}px) scaleY(${stretch})`,
        });
      }
      for (const [key, last] of from) {
        if (!to.has(key) && last.onScreen) fadeOut(key, last);
      }
    },
    stop,
    dispose() {
      stop();
      list.removeEventListener("click", capture, true);
    },
  };
}

/** `toggleKey` changes when a group or its Settled fold opens or closes. */
export function useTaskGroupToggleMotion(toggleKey: string, dragging: boolean) {
  const motionRef = useRef<ReturnType<typeof createTaskGroupToggleMotion> | null>(null);
  const shownKeyRef = useRef(toggleKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- animates rows from where they were before the toggle's commit, and clears transforms a drag would measure
  useLayoutEffect(() => {
    if (dragging) motionRef.current?.stop();
    if (shownKeyRef.current === toggleKey) return;
    shownKeyRef.current = toggleKey;
    motionRef.current?.play();
  }, [toggleKey, dragging]);
  return (list: HTMLUListElement) => {
    const motion = createTaskGroupToggleMotion(list);
    motionRef.current = motion;
    return () => {
      motion.dispose();
      if (motionRef.current === motion) motionRef.current = null;
    };
  };
}

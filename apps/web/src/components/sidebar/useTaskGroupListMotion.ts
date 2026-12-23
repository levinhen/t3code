import { type RefObject, useLayoutEffect, useRef } from "react";

import { createSidebarListMotion } from "../Sidebar.motion";
import { hasSidebarRowExit } from "./forkSidebarRowExit";

type ListMotion = ReturnType<typeof createSidebarListMotion>;

function attachListMotion(node: HTMLUListElement, slot: RefObject<ListMotion | null>) {
  const motion = createSidebarListMotion(node);
  slot.current = motion;
  motion.update(false);
  return () => {
    motion.dispose();
    if (slot.current === motion) slot.current = null;
  };
}

/**
 * Gives a task group's own lists the sidebar's Delete and Settle exits. Only those animate here:
 * drags and status reorders inside a group keep moving rows at once, as they always have. A toggle
 * is animated for the whole group by `forkTaskGroupToggleMotion.ts`.
 */
export function useTaskGroupListMotion(layoutKey: string, toggleKey: string) {
  const membersRef = useRef<ListMotion | null>(null);
  const settledRef = useRef<ListMotion | null>(null);
  const measuredKeyRef = useRef<string | null>(null);
  const shownToggleKeyRef = useRef(toggleKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the group's rows after each membership change so a removed row's exit starts where it was
  useLayoutEffect(() => {
    if (measuredKeyRef.current === layoutKey) return;
    measuredKeyRef.current = layoutKey;
    const toggled = shownToggleKeyRef.current !== toggleKey;
    shownToggleKeyRef.current = toggleKey;
    const animate = !toggled && hasSidebarRowExit();
    membersRef.current?.update(animate);
    settledRef.current?.update(animate);
  }, [layoutKey, toggleKey]);
  return {
    attachMembers: (node: HTMLUListElement) => attachListMotion(node, membersRef),
    attachSettled: (node: HTMLUListElement) => attachListMotion(node, settledRef),
  };
}

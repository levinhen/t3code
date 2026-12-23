import { observeResize } from "~/lib/observeResize";

// Wider items (a branch, a long badge) fade along the mask; an icon hides whole or not at all.
const ICON_MAX_WIDTH = 24;

/**
 * While a row is hovered or focused, publishes how far its buttons reach over `[data-row-lead]`,
 * which `sidebarRowHover.css` fades out. The observer reports before paint and forces no layout.
 */
function trackRowCover(row: HTMLElement, findControls: () => readonly Element[]) {
  let covered: HTMLElement | null = null;
  const clear = () => {
    covered?.removeAttribute("data-row-cover");
    covered = null;
  };
  const measure = () => {
    const lead = row.querySelector<HTMLElement>("[data-row-lead]");
    const starts = findControls()
      .map((control) => control.getBoundingClientRect())
      .filter((rect) => rect.width > 0)
      .map((rect) => rect.left);
    clear();
    if (lead === null || starts.length === 0) return;
    const end = lead.getBoundingClientRect().right;
    let start = Math.min(...starts);
    for (const item of lead.children) {
      const rect = item.getBoundingClientRect();
      if (rect.width <= ICON_MAX_WIDTH && rect.left < start && rect.right > start) {
        start = rect.left;
      }
    }
    if (start >= end) return;
    covered = lead;
    lead.style.setProperty("--row-cover", `${end - start}px`);
    lead.setAttribute("data-row-cover", "");
  };
  let unobserve: (() => void) | null = null;
  const stop = () => {
    unobserve?.();
    unobserve = null;
  };
  const start = () => {
    stop();
    const lead = row.querySelector("[data-row-lead]");
    if (lead) unobserve = observeResize([lead, ...findControls()], measure);
  };
  row.addEventListener("pointerenter", start);
  row.addEventListener("focusin", start);
  row.addEventListener("pointerleave", stop);
  return () => {
    stop();
    clear();
    row.removeEventListener("pointerenter", start);
    row.removeEventListener("focusin", start);
    row.removeEventListener("pointerleave", stop);
  };
}

/** Marks a thread row's right end: its label first, then the buttons that stack over it. */
export const sidebarRowEnd = {
  "data-row-end": "",
  ref: (end: HTMLElement | null) => {
    const row = end?.closest<HTMLElement>("[data-sidebar-row]");
    if (!end || !row) return;
    return trackRowCover(row, () =>
      [...end.children].slice(1).filter((child) => !child.hasAttribute("data-jump-hint")),
    );
  },
};

/** Marks a task group header's buttons, which show while any of the group is hovered. */
export const sidebarTaskGroupActions = {
  "data-row-actions": "",
  ref: (actions: HTMLElement | null) => {
    const group = actions?.closest<HTMLElement>("[data-task-group]");
    if (!actions || !group) return;
    return trackRowCover(group, () => [actions]);
  },
};

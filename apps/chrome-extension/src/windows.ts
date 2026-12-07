// Agent windows: one per window key, each labelled by a small number that cycles as windows close.
export const MAX_WINDOW_NUMBER = 9;
/** Chrome has exactly nine group colors, so a number keeps its color. */
const COLORS: ReadonlyArray<chrome.tabGroups.Color> = [
  "blue",
  "red",
  "yellow",
  "green",
  "pink",
  "purple",
  "cyan",
  "orange",
  "grey",
];

export interface AgentWindow {
  readonly windowId: number;
  readonly groupId: number;
  readonly number: number;
  readonly name: string;
}

/** The smallest number no open agent window uses, wrapping when all nine are taken. */
export function nextWindowNumber(used: ReadonlyArray<number>): number {
  for (let number = 1; number <= MAX_WINDOW_NUMBER; number += 1) {
    if (!used.includes(number)) return number;
  }
  return (used.length % MAX_WINDOW_NUMBER) + 1;
}

export const groupTitle = (number: number, name: string) => {
  const label = name.trim().slice(0, 40);
  return label ? `${number} · ${label}` : String(number);
};

export const groupColor = (number: number): chrome.tabGroups.Color =>
  COLORS[(number - 1) % COLORS.length] ?? "grey";

/** Near the window the user last used, so the agent window opens on the same display. */
export async function placement(): Promise<{
  left?: number;
  top?: number;
  width?: number;
  height?: number;
}> {
  const last = await chrome.windows.getLastFocused({ windowTypes: ["normal"] }).catch(() => null);
  if (!last || last.state !== "normal" || last.left === undefined || last.top === undefined)
    return {};
  return {
    left: last.left + 40,
    top: last.top + 40,
    ...(last.width === undefined ? {} : { width: last.width }),
    ...(last.height === undefined ? {} : { height: last.height }),
  };
}

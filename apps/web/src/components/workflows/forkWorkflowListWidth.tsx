import { useGT } from "gt-react";
import { type CSSProperties, useState } from "react";

import { RESIZABLE_WIDTH_PROPERTY, useResizableWidth } from "~/hooks/useResizableWidth";
import { observeResize } from "~/lib/observeResize";

const MIN_WIDTH = 280;
const DETAIL_MIN_WIDTH = 360;

/**
 * The Workflows page's list column, dragged by its right edge and remembered across launches.
 * Until a width is chosen it is 42% of the row, between 340 and 620 pixels.
 */
export function useWorkflowListWidth(wide: boolean) {
  const gt = useGT();
  const [defaultWidth, setDefaultWidth] = useState(420);
  const [maxWidth, setMaxWidth] = useState(620);
  const { width, setWidth, handlers } = useResizableWidth({
    storageKey: "t3code.workflowListWidth",
    defaultWidth,
    minWidth: MIN_WIDTH,
    maxWidth,
    edge: "right",
  });

  const ref = (list: HTMLElement | null) => {
    const row = list?.parentElement;
    if (!row) return;
    const measure = () => {
      setDefaultWidth(Math.round(Math.min(620, Math.max(340, row.clientWidth * 0.42))));
      setMaxWidth(Math.max(MIN_WIDTH, row.clientWidth - DETAIL_MIN_WIDTH));
    };
    measure();
    return observeResize(row, measure);
  };
  if (!wide) return { ref, style: undefined, handle: null };

  const style = {
    [RESIZABLE_WIDTH_PROPERTY]: `${width}px`,
    width: `var(${RESIZABLE_WIDTH_PROPERTY})`,
  } as CSSProperties;
  const handle = (
    <div
      role="separator"
      aria-label={gt`Resize the list`}
      aria-orientation="vertical"
      aria-valuenow={width}
      aria-valuemin={MIN_WIDTH}
      aria-valuemax={maxWidth}
      tabIndex={0}
      className="group absolute inset-y-0 right-0 z-40 w-1 translate-x-1/2 cursor-col-resize touch-none outline-none select-none any-pointer-coarse:w-2"
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        const next =
          event.key === "ArrowLeft"
            ? width - 16
            : event.key === "ArrowRight"
              ? width + 16
              : event.key === "Home"
                ? MIN_WIDTH
                : event.key === "End"
                  ? maxWidth
                  : null;
        if (next === null) return;
        event.preventDefault();
        event.stopPropagation();
        setWidth(next);
      }}
      {...handlers}
    >
      <span
        aria-hidden
        className="pointer-events-none absolute inset-y-0 left-1/2 w-px -translate-x-1/2 transition-colors duration-150 group-hover:bg-primary/60 group-focus-visible:bg-primary/60 group-active:bg-primary/60"
      />
    </div>
  );
  return { ref, style, handle };
}

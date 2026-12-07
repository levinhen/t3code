import type { ReactNode } from "react";

import { contextWindowTone } from "~/lib/contextWindow";

/**
 * Wraps a round primary button in a ring that fills clockwise with the context used. The wrapper
 * stays when there is no reading, so the button keeps its DOM node as readings come and go.
 */
export function ComposerContextRing({
  usedPercent,
  children,
}: {
  readonly usedPercent: number | null;
  readonly children: ReactNode;
}) {
  const tone = usedPercent === null ? null : contextWindowTone(usedPercent);
  return (
    <span className="relative inline-flex shrink-0">
      {children}
      {usedPercent === null ? null : (
        <svg
          aria-hidden="true"
          data-composer-context-ring={usedPercent}
          viewBox="0 0 38 38"
          className="pointer-events-none absolute -top-[3px] -left-[3px] size-[calc(100%+6px)] -rotate-90"
        >
          <circle
            cx="19"
            cy="19"
            r="18"
            fill="none"
            strokeWidth="1.5"
            className="stroke-muted-foreground/25 dark:stroke-muted-foreground/20"
          />
          {usedPercent > 0 ? (
            <circle
              cx="19"
              cy="19"
              r="18"
              fill="none"
              strokeWidth="1.5"
              strokeLinecap="round"
              pathLength={100}
              strokeDasharray={`${usedPercent} 100`}
              className={
                tone === "error"
                  ? "stroke-error"
                  : tone === "warning"
                    ? "stroke-warning"
                    : "stroke-muted-foreground"
              }
            />
          ) : null}
        </svg>
      )}
    </span>
  );
}

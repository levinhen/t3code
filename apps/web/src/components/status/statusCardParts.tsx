import { ChevronRightIcon } from "lucide-react";
import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export function CardAction(props: {
  readonly label: string;
  readonly onClick: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  readonly children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      label={props.label}
      render={
        <Button
          variant="ghost-muted"
          size="icon-xs"
          aria-label={props.label}
          onClick={(event) => {
            event.stopPropagation();
            props.onClick(event);
          }}
        />
      }
    >
      {props.children}
    </SharedTooltipTrigger>
  );
}

/** Hover actions that float over a card's corner, so titles keep the full width. */
export function CardToolbar(props: { readonly children: ReactNode }) {
  return (
    <div className="absolute top-1.5 right-1.5 flex items-center rounded-md border bg-popover p-0.5 opacity-0 shadow-xs transition-opacity group-hover/card:opacity-100 group-focus-within/card:opacity-100 pointer-coarse:opacity-100">
      {props.children}
    </div>
  );
}

/** One bordered list of rows; `hot` tints the threads waiting on the user. */
export function RowList(props: { readonly hot?: boolean; readonly children: ReactNode }) {
  return (
    <div
      className={cn(
        "divide-y divide-border/70 overflow-hidden rounded-lg border bg-card text-card-foreground shadow-xs/5",
        props.hot && "border-warning/40 bg-warning/4",
      )}
    >
      {props.children}
    </div>
  );
}

/** A folded section's header: the whole row toggles it, the action sits on its right. */
export function FoldHeader(props: {
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly marker: ReactNode;
  readonly title: string;
  readonly count: number;
  readonly detail: string | null;
  readonly action: ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-lg px-1 hover:bg-accent/40">
      <button
        type="button"
        aria-expanded={props.open}
        onClick={props.onToggle}
        className="flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <ChevronRightIcon
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground transition-transform",
            props.open && "rotate-90",
          )}
        />
        {props.marker}
        <span className="font-medium">{props.title}</span>
        <span className="text-xs tabular-nums text-muted-foreground">{props.count}</span>
        {props.detail === null ? null : (
          <span className="min-w-0 truncate text-xs text-muted-foreground">{props.detail}</span>
        )}
      </button>
      {props.action}
    </div>
  );
}

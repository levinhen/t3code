import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";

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

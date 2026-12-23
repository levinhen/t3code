import { part, plural, T, useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";

import { cn } from "~/lib/utils";

import { oldLineRect, type OldDrafts } from "./designCanvasLayout";

/** Everything the user set aside, as one line under the rest of the canvas. */
export function DesignOldDrafts(props: {
  readonly old: OldDrafts;
  readonly shown: boolean;
  readonly onShow: (shown: boolean) => void;
}) {
  const { old, shown } = props;
  const gt = useGT();
  const { x, y, width } = oldLineRect(old);
  const count = old.rows.reduce((pages, { frames }) => pages + frames.length, 0);
  return (
    <div className="absolute" style={{ left: x, top: y, width }}>
      <button
        type="button"
        aria-expanded={shown}
        className="pointer-events-auto absolute top-0 left-0 flex w-[calc(100%/var(--canvas-inverse))] origin-top-left scale-(--canvas-inverse) cursor-pointer items-center gap-1.5 rounded-sm py-1 text-xs whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        onClick={() => props.onShow(!shown)}
      >
        <ChevronRightIcon className={cn("-ml-1 size-3.5 shrink-0", shown && "rotate-90")} />
        <span className="font-semibold">
          <T context="drafts of a design the user moved out of the way">Old drafts</T>
        </span>
        <span>{gt`${plural({ count }, { "=1": "1 page", other: part`${{ count }} pages` })}`}</span>
        <span aria-hidden className="h-px min-w-4 flex-1 bg-border" />
      </button>
    </div>
  );
}

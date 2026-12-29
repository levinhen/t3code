import type { DesignVariantRef } from "@t3tools/contracts/designs";
import {
  type DesignRequest,
  designProgress,
  designVariantName,
  designVariantsInUse,
} from "@t3tools/shared/designStudio";
import { useViewport } from "@xyflow/react";
import { part, plural, T, useGT } from "gt-react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  LogOutIcon,
  Maximize2Icon,
  MousePointerClickIcon,
} from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Toggle } from "../ui/toggle";
import type { Rect } from "./designCanvasLayout";
import { canAskDesign, type DesignSelection } from "./useDesignSelection";
import type { DesignThread } from "./useDesignThread";

/** What can be done with the selected pages, under them. */
export function DesignToolbar(props: {
  readonly thread: DesignThread;
  readonly selection: DesignSelection;
  readonly frame: Rect;
  readonly screen: { readonly width: number; readonly height: number };
  readonly entered: boolean;
  readonly onEnter: () => void;
  readonly onLeave: () => void;
  readonly onShowPage: () => void;
  /** The selected drafts moved: to the old ones, or back. */
  readonly onSetAside: (aside: boolean) => void;
}) {
  const { thread, selection, frame, screen, entered } = props;
  const { variants, parts } = selection;
  const { phone, aside } = designProgress(thread.design.steps);
  const gt = useGT();
  const { x, y, zoom } = useViewport();
  const [picking, setPicking] = useState(false);
  const [moving, setMoving] = useState(false);
  const left = frame.x * zoom + x;
  const top = frame.y * zoom + y;
  const right = left + frame.width * zoom;
  const bottom = top + frame.height * zoom;
  if (right < 0 || left > screen.width || bottom < 0 || top > screen.height) return null;

  const canAsk = canAskDesign(thread);
  const ask = (request: DesignRequest) => void selection.ask(request);
  const [first, second] = variants;
  const makePage = async (variant: DesignVariantRef) => {
    setPicking(true);
    await thread.pick(variant);
    setPicking(false);
  };
  const cannotMakePage = !thread.canWrite || !canAsk || picking;

  const current = variants.filter((variant) => !aside.has(designVariantName(variant)));
  const puttingBack = current.length === 0;
  const moved = puttingBack ? variants : current;
  const inUse = designVariantsInUse(thread.design.steps);
  const setAside = async () => {
    setMoving(true);
    const done = await thread.setAside(moved, !puttingBack);
    setMoving(false);
    if (!done) return;
    selection.setBoxing(false);
    props.onSetAside(!puttingBack);
  };
  return (
    <div
      className="absolute top-0 left-0 z-5 flex w-max max-w-[calc(100%-1rem)] flex-wrap items-center gap-0.5 rounded-lg border bg-popover p-1 shadow-md"
      style={{
        // Under the page and never off the screen, whatever size its buttons give it.
        transform: `translate(clamp(8px, ${(left + right) / 2}px - 50%, ${screen.width - 8}px - 100%), clamp(8px, ${bottom + 8}px, ${screen.height - 52}px - 100%))`,
      }}
    >
      {selection.many ? null : second !== undefined ? (
        <Button
          size="sm"
          disabled={!canAsk}
          onClick={() => ask({ type: "round", from: "mix", variants })}
        >
          {gt`Mix ${{ first: designVariantName(first!) }} and ${{ second: designVariantName(second) }}`}
        </Button>
      ) : first !== undefined ? (
        <>
          <Button
            size="sm"
            disabled={selection.isPageSource(first) ? false : cannotMakePage}
            onClick={() =>
              selection.isPageSource(first) ? props.onShowPage() : void makePage(first)
            }
          >
            {picking ? <Spinner /> : null}
            <T context="button: the selected design variant becomes the page to refine">
              Go on with this
            </T>
          </Button>
          {selection.startsOver ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={cannotMakePage}
              onClick={() => void makePage(first)}
            >
              {gt`Start over from ${{ letter: designVariantName(first) }}`}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            disabled={!canAsk}
            onClick={() => ask({ type: "round", from: "near", variants })}
          >
            <T>Three more like it</T>
          </Button>
        </>
      ) : (
        <>
          <Toggle
            size="sm"
            pressed={selection.picking}
            disabled={!canAsk}
            onPressedChange={(pressed) => {
              selection.setPicking(pressed);
              if (pressed && !entered) props.onEnter();
            }}
          >
            <MousePointerClickIcon />
            <T context="button: clicks on the page then select its elements">Select on the page</T>
          </Toggle>
          {phone ? null : (
            <Button
              size="sm"
              variant="ghost"
              disabled={!canAsk || parts.length > 0}
              onClick={() => ask({ type: "edit", change: "phone" })}
            >
              <T>Add the phone layout</T>
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            disabled={!canAsk}
            onClick={() => ask({ type: "edit", change: "bolder", parts })}
          >
            <T>Bolder</T>
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!canAsk}
            onClick={() => ask({ type: "edit", change: "calmer", parts })}
          >
            <T>Calmer</T>
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!canAsk}
            onClick={() => ask({ type: "round", from: "page", parts })}
          >
            <T>Three more from this</T>
          </Button>
        </>
      )}
      {second !== undefined ? null : (
        <>
          <span aria-hidden className="mx-0.5 h-4 w-px bg-border" />
          {entered ? (
            <Button size="sm" variant="ghost" onClick={props.onLeave}>
              <LogOutIcon />
              <T context="button: stops using the enlarged page, back to the canvas">Exit</T>
            </Button>
          ) : (
            <Button size="sm" variant="ghost" onClick={props.onEnter}>
              <Maximize2Icon />
              <T>Enlarge</T>
            </Button>
          )}
        </>
      )}
      {moved.length === 0 ? null : (
        <Button
          size="sm"
          variant="ghost"
          disabled={
            !thread.canWrite ||
            moving ||
            ((thread.agent.type === "working" || thread.agent.type === "asking") &&
              moved.some((variant) => inUse.has(designVariantName(variant))))
          }
          onClick={() => void setAside()}
        >
          {moving ? <Spinner /> : puttingBack ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
          {puttingBack
            ? gt`${plural(
                { count: moved.length },
                { "=1": "Put back", other: part`Put ${{ count: moved.length }} pages back` },
              )}`
            : gt`${plural(
                { count: moved.length },
                {
                  "=1": "Move to old drafts",
                  other: part`Move ${{ count: moved.length }} pages to old drafts`,
                },
              )}`}
        </Button>
      )}
    </div>
  );
}

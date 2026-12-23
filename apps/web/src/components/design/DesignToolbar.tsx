import type { DesignVariantRef } from "@t3tools/contracts";
import {
  type DesignRequest,
  designProgress,
  designVariantName,
} from "@t3tools/shared/designStudio";
import { useViewport } from "@xyflow/react";
import { T, useGT } from "gt-react";
import { LogOutIcon, Maximize2Icon, MousePointerClickIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Toggle } from "../ui/toggle";
import type { Rect } from "./designCanvasLayout";
import { canAskDesign, type DesignSelection } from "./useDesignSelection";
import type { DesignThread } from "./useDesignThread";

/** What can be done with the selected pages, under the one selected last. */
export function DesignToolbar(props: {
  readonly thread: DesignThread;
  readonly selection: DesignSelection;
  readonly frame: Rect;
  readonly screen: { readonly width: number; readonly height: number };
  readonly entered: boolean;
  readonly onEnter: () => void;
  readonly onLeave: () => void;
  readonly onShowPage: () => void;
}) {
  const { thread, selection, frame, screen, entered } = props;
  const { variants, parts } = selection;
  const { phone } = designProgress(thread.design.steps);
  const gt = useGT();
  const { x, y, zoom } = useViewport();
  const [picking, setPicking] = useState(false);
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
  return (
    <div
      className="absolute top-0 left-0 z-5 flex w-max max-w-[calc(100%-1rem)] flex-wrap items-center gap-0.5 rounded-lg border bg-popover p-1 shadow-md"
      style={{
        // Under the page and never off the screen, whatever size its buttons give it.
        transform: `translate(clamp(8px, ${(left + right) / 2}px - 50%, ${screen.width - 8}px - 100%), clamp(8px, ${bottom + 8}px, ${screen.height - 52}px - 100%))`,
      }}
    >
      {second !== undefined ? (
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
    </div>
  );
}

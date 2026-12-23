import { designPagePath } from "@t3tools/shared/designStudio";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { HtmlPickContext } from "../files/htmlPickContext";
import { HtmlTweaks } from "../files/HtmlTweaks";
import { Button } from "../ui/button";
import { CanvasBarDivider, type CanvasScreen, CanvasStage, SMALLEST_OVERVIEW } from "./CanvasStage";
import { DesignBriefCard } from "./DesignBriefCard";
import {
  boundsOf,
  briefRect,
  BRIEF_SCALE,
  briefWidth,
  type CanvasLayout,
  designCanvasLayout,
  PAGE_ID,
  readVariantName,
  type Rect,
  viewOf,
} from "./designCanvasLayout";
import { DesignFrame } from "./DesignFrame";
import { DesignRounds, useMissingVariants, usePageNote } from "./DesignRounds";
import { DesignStatus } from "./DesignStatus";
import { DesignToolbar } from "./DesignToolbar";
import { canAskDesign, type DesignSelection } from "./useDesignSelection";
import { useDesignFile, type DesignThread } from "./useDesignThread";

/** What the camera keeps in view: null once the user moved it themselves. */
type Shot =
  | { readonly on: "opening" | "all" | "newest" }
  | { readonly on: "row" | "frame"; readonly id: string }
  | null;

/**
 * The design on one canvas: the brief, every round and the page. Selecting a page is what the
 * conversation's words are about; its toolbar has the ready-made requests.
 */
export default function DesignCanvas(props: {
  readonly thread: DesignThread;
  readonly selection: DesignSelection;
  readonly onShowConversation: () => void;
}) {
  const { thread, selection } = props;
  const { design } = thread;
  const gt = useGT();
  const layout = designCanvasLayout(design);
  const [screen, setScreen] = useState<CanvasScreen | null>(null);
  const [briefHeight, setBriefHeight] = useState<number | null>(null);

  // What puts something new on the canvas also takes the camera there; other changes leave it.
  const arrivals = design.steps.filter(
    (step) =>
      step._tag === "Round" ||
      step._tag === "Pick" ||
      (step._tag === "Edit" && step.change === "phone"),
  );
  const [place, setPlace] = useState<{
    readonly arrivals: number;
    readonly shot: Shot;
    /** The page the pointer goes into. */
    readonly entered: string | null;
  }>({ arrivals: arrivals.length, shot: { on: "opening" }, entered: null });
  const { shot, entered } =
    place.arrivals === arrivals.length ? place : { shot: { on: "newest" } as const, entered: null };
  const go = (next: { readonly shot?: Shot; readonly entered?: string | null }) =>
    setPlace({ arrivals: arrivals.length, shot, entered, ...next });

  const { rows, lines } = layout;
  const frames = rows.flatMap((row) => row.frames);
  const pageRow = rows.find((row) => row.round === null);
  const alone = rows.length === 0;
  const width = screen === null ? null : briefWidth(alone, screen.width);
  const brief = width === null || briefHeight === null ? null : briefRect(width, briefHeight);
  const newest = arrivals.at(-1)?._tag === "Edit" ? (pageRow ?? rows.at(-1)) : rows.at(-1);
  const view =
    screen === null || brief === null ? null : viewFor({ shot, screen, layout, brief, newest });

  const missing = useMissingVariants(thread);
  const pagePath = designPagePath(design);
  const page = useDesignFile(thread, pagePath);
  const { parts, picking } = selection;
  const picker = {
    picking,
    picked: parts.map(({ selector }) => selector),
    onPick: selection.pickPart,
  };

  const enter = (id: string) => {
    selection.selectOnly(readVariantName(id) === null ? PAGE_ID : id);
    go({ shot: { on: "frame", id }, entered: id });
  };
  const leave = (next: Shot) => {
    selection.setPicking(false);
    go({ shot: next, entered: null });
  };
  const showPage = () => {
    selection.selectPage();
    go({ shot: { on: "frame", id: PAGE_ID }, entered: null });
  };
  const pageNote = usePageNote(design.steps);
  const last = selection.selected.at(-1);
  const toolbarFrame = frames.find(({ id }) => id === (entered ?? last));
  return (
    <div className="@container flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col @3xl:flex-row">
        <HtmlTweaks
          target={{
            environmentId: thread.threadRef.environmentId,
            cwd: thread.cwd,
            relativePath: pagePath,
          }}
          contents={thread.canWrite ? page.contents : null}
          side={{
            open: selection.controlsOpen,
            disabled: thread.agent.type === "working",
            onClose: selection.closeControls,
          }}
        >
          <CanvasStage
            label={gt`Design canvas`}
            onScreen={setScreen}
            view={view}
            onMoved={() => go({ shot: null })}
            onBackground={() => (entered === null ? selection.clear() : leave(null))}
            onEscape={entered === null ? null : () => leave({ on: "row", id: entered })}
            percent={!alone}
            bar={
              <>
                <CanvasBarDivider />
                <Button size="xs" variant="ghost" onClick={() => leave({ on: "all" })}>
                  <T context="button: fits every page of the design on the canvas">See all</T>
                </Button>
                {alone ? null : (
                  <>
                    {pageRow === undefined ? null : (
                      <Button size="xs" variant="ghost" onClick={showPage}>
                        <T context="button: brings the design's final page into view">
                          See the page
                        </T>
                      </Button>
                    )}
                    <CanvasBarDivider />
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={!canAskDesign(thread)}
                      onClick={() => void selection.ask({ type: "round", from: "fresh" })}
                    >
                      <T>Three new ones</T>
                    </Button>
                  </>
                )}
              </>
            }
            overlay={
              <>
                <DesignStatus
                  thread={thread}
                  missing={missing}
                  variantIn={(path) =>
                    frames.find((frame) => frame.kind === "variant" && frame.path === path)?.id
                  }
                  onShowConversation={props.onShowConversation}
                />
                {toolbarFrame === undefined || screen === null ? null : (
                  <DesignToolbar
                    thread={thread}
                    selection={selection}
                    frame={toolbarFrame}
                    screen={screen}
                    entered={entered === toolbarFrame.id}
                    onEnter={() => enter(toolbarFrame.id)}
                    onLeave={() => leave({ on: "row", id: toolbarFrame.id })}
                    onShowPage={showPage}
                  />
                )}
              </>
            }
          >
            {width === null ? null : (
              <DesignBriefCard
                thread={thread}
                selection={selection}
                width={width}
                onHeight={setBriefHeight}
              />
            )}
            {lines.map(({ x, from, to, names }) => (
              <div
                key={`${x} ${from}`}
                className="absolute w-(--canvas-line) -translate-x-1/2 bg-muted-foreground/50"
                style={{
                  left: x,
                  top: from,
                  height: `calc(${to - from}px - ${NAMES_HEIGHT[names]}px * var(--canvas-inverse))`,
                }}
              />
            ))}
            {/* First, so that a later pick, which moves its row, does not move its frame in
                the document: that would load the page again. */}
            <HtmlPickContext value={picker}>
              {pageRow?.frames.map((frame) => (
                <DesignFrame
                  key={frame.id}
                  frame={frame}
                  name={
                    frame.kind === "page"
                      ? gt({ context: "the design's final page" })`Page`
                      : gt`Phone`
                  }
                  entered={entered === frame.id}
                  thread={thread}
                  note={frame.kind === "page" ? pageNote : null}
                  selected={selection.pageSelected}
                  loads
                  followed
                  onSelect={() => selection.toggle(PAGE_ID)}
                  onEnter={() => enter(frame.id)}
                />
              ))}
            </HtmlPickContext>
            <DesignRounds
              thread={thread}
              rows={rows}
              selected={selection.selected}
              entered={entered}
              onSelect={selection.toggle}
              onEnter={enter}
            />
          </CanvasStage>
        </HtmlTweaks>
      </div>
    </div>
  );
}

/** Screen pixels `CanvasLabel` takes above a row: the row's own name, or that over its pages'. */
const NAMES_HEIGHT = { 1: 28, 2: 50 };

function viewFor(input: {
  readonly shot: Shot;
  readonly screen: CanvasScreen;
  readonly layout: CanvasLayout;
  readonly brief: Rect;
  readonly newest: Rect | undefined;
}) {
  const { shot, screen, layout, brief, newest } = input;
  if (shot === null) return null;
  // Alone, the brief is read rather than looked over.
  if (newest === undefined)
    return viewOf(brief, screen, { min: 1 / BRIEF_SCALE, max: 1 / BRIEF_SCALE });
  const all = viewOf(boundsOf([brief, ...layout.rows]), screen);
  switch (shot.on) {
    case "all":
      return all;
    case "opening":
      return all.zoom < SMALLEST_OVERVIEW ? viewOf(newest, screen) : all;
    case "newest":
      return viewOf(newest, screen);
    case "row":
    case "frame": {
      const row = layout.rows.find(({ frames }) => frames.some(({ id }) => id === shot.id));
      const rect = shot.on === "row" ? row : row?.frames.find(({ id }) => id === shot.id);
      return viewOf(rect ?? newest, screen);
    }
  }
}

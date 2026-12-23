import "@xyflow/react/dist/base.css";

import {
  DESIGN_LETTERS,
  designPagePath,
  designProgress,
  designVariantName,
  designVariantPath,
} from "@t3tools/shared/designStudio";
import {
  Background,
  BackgroundVariant,
  ReactFlow,
  useReactFlow,
  useViewportStore,
  ViewportPortal,
} from "@xyflow/react";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { MinusIcon, PlusIcon } from "lucide-react";
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";

import { useMediaQuery } from "~/hooks/useMediaQuery";
import { observeResize } from "~/lib/observeResize";

import { HtmlPickContext } from "../files/htmlPickContext";
import { HtmlTweaks } from "../files/HtmlTweaks";
import { HtmlTweakValuesContext } from "../files/htmlTweakValuesContext";
import { Button } from "../ui/button";
import { DesignBriefCard } from "./DesignBriefCard";
import {
  boundsOf,
  briefRect,
  BRIEF_SCALE,
  briefWidth,
  type CanvasFrame,
  type CanvasLayout,
  designCanvasLayout,
  PAGE_ID,
  type Rect,
  viewOf,
} from "./designCanvasLayout";
import { CanvasLabel, DesignFrame } from "./DesignFrame";
import { DesignStatus } from "./DesignStatus";
import { DesignToolbar } from "./DesignToolbar";
import { designStepText } from "./designTrail";
import { canAskDesign, type DesignSelection } from "./useDesignSelection";
import { useDesignFile, type DesignThread } from "./useDesignThread";

/** Rounds before these load a page only once it is selected. */
const LOADED_ROUNDS = 5;
/** Below this the whole design is too small to open on. */
const SMALLEST_OVERVIEW = 0.1;
const MIN_ZOOM = 0.04;

interface Screen {
  readonly width: number;
  readonly height: number;
}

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
  const m = useMessages();
  const layout = designCanvasLayout(design);
  const { rounds, picked, edits } = designProgress(design.steps);
  const [screen, setScreen] = useState<Screen | null>(null);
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

  // One call per letter: a round always has the same three files.
  const newestFiles = {
    A: useDesignFile(thread, designVariantPath(design, Math.max(1, rounds), "A")),
    B: useDesignFile(thread, designVariantPath(design, Math.max(1, rounds), "B")),
    C: useDesignFile(thread, designVariantPath(design, Math.max(1, rounds), "C")),
  };
  const missing =
    rounds === 0
      ? []
      : DESIGN_LETTERS.flatMap((letter) =>
          newestFiles[letter].contents === null && !newestFiles[letter].loading
            ? [designVariantPath(design, rounds, letter)]
            : [],
        );
  const pagePath = designPagePath(design);
  const page = useDesignFile(thread, pagePath);
  // Older rounds rarely change, so they are not read again after every command of a run.
  const settled: DesignThread = {
    ...thread,
    mutationId: thread.agent.type === "working" ? "working" : "settled",
  };
  const { parts, picking } = selection;
  const picker = {
    picking,
    picked: parts.map(({ selector }) => selector),
    onPick: selection.pickPart,
  };

  const enter = (frame: CanvasFrame) => {
    selection.selectOnly(frame.kind === "variant" ? frame.id : PAGE_ID);
    go({ shot: { on: "frame", id: frame.id }, entered: frame.id });
  };
  const leave = (next: Shot) => {
    selection.setPicking(false);
    go({ shot: next, entered: null });
  };
  const showPage = () => {
    selection.selectPage();
    go({ shot: { on: "frame", id: PAGE_ID }, entered: null });
  };
  const pageNote =
    picked === null
      ? null
      : edits === 0
        ? gt`From ${{ letter: designVariantName(picked) }}`
        : gt`From ${{ letter: designVariantName(picked) }}, ${plural(
            { count: edits },
            { "=1": "changed once", other: part`changed ${{ count: edits }} times` },
          )}`;
  const nameOf = ({ id, kind }: CanvasFrame) =>
    kind === "variant"
      ? id
      : kind === "page"
        ? gt({ context: "the design's final page" })`Page`
        : gt`Phone`;
  const frameProps = (frame: CanvasFrame) => ({
    frame,
    name: nameOf(frame),
    entered: entered === frame.id,
    onEnter: () => enter(frame),
  });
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
          <section
            ref={(element) => {
              if (element === null) return;
              return observeResize(element, () => {
                const { clientWidth, clientHeight } = element;
                // Nothing to fit while the conversation covers it.
                if (clientWidth > 0 && clientHeight > 0) {
                  setScreen({ width: clientWidth, height: clientHeight });
                }
              });
            }}
            aria-label={gt`Design canvas`}
            className="relative min-h-0 min-w-0 flex-1 bg-muted/40"
            onKeyDown={(event) => {
              if (event.key !== "Escape" || entered === null) return;
              event.stopPropagation();
              leave({ on: "row", id: entered });
            }}
          >
            <ReactFlow
              nodes={NOTHING}
              edges={NOTHING}
              minZoom={MIN_ZOOM}
              maxZoom={2}
              panOnScroll
              panOnScrollSpeed={1}
              zoomOnDoubleClick={false}
              paneDragThreshold={4}
              nodesDraggable={false}
              nodesConnectable={false}
              elementsSelectable={false}
              deleteKeyCode={null}
              selectionKeyCode={null}
              multiSelectionKeyCode={null}
              panActivationKeyCode={null}
              proOptions={{ hideAttribution: true }}
              onMoveStart={(event) => {
                if (event !== null && shot !== null) go({ shot: null });
              }}
              onPaneClick={() => (entered === null ? selection.clear() : leave(null))}
            >
              <CanvasDots />
              <CanvasCamera view={view} />
              <ViewportPortal>
                <ConstantSizes>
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
                  {rows.map((row) =>
                    row.round === null ? null : (
                      <div
                        key={row.round.round}
                        className="absolute"
                        style={{ left: row.x, top: row.y, width: row.width }}
                      >
                        <CanvasLabel
                          raised
                          name={gt`Round ${{ round: row.round.round }}`}
                          text={designStepText(row.round, m) ?? ""}
                        />
                      </div>
                    ),
                  )}
                  {/* First, so that a later pick, which moves its row, does not move its frame in
                      the document: that would load the page again. */}
                  <HtmlPickContext value={picker}>
                    {pageRow?.frames.map((frame) => (
                      <DesignFrame
                        key={frame.id}
                        {...frameProps(frame)}
                        thread={thread}
                        note={frame.kind === "page" ? pageNote : null}
                        selected={selection.pageSelected}
                        loads
                        followed
                        onSelect={() => selection.toggle(PAGE_ID)}
                      />
                    ))}
                  </HtmlPickContext>
                  <HtmlTweakValuesContext value={null}>
                    {rows.flatMap(({ round, frames: variants }) =>
                      round === null
                        ? []
                        : variants.map((frame) => {
                            const selected = selection.selected.includes(frame.id);
                            const latest = round.round === rounds;
                            return (
                              <DesignFrame
                                key={frame.id}
                                {...frameProps(frame)}
                                thread={latest ? thread : settled}
                                selected={selected}
                                loads={selected || round.round > rounds - LOADED_ROUNDS}
                                followed={latest}
                                onSelect={() => selection.toggle(frame.id)}
                              />
                            );
                          }),
                    )}
                  </HtmlTweakValuesContext>
                </ConstantSizes>
              </ViewportPortal>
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
                  onEnter={() => enter(toolbarFrame)}
                  onLeave={() => leave({ on: "row", id: toolbarFrame.id })}
                  onShowPage={showPage}
                />
              )}
              <CanvasBar onZoom={() => go({ shot: null })} percent={!alone}>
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
              </CanvasBar>
            </ReactFlow>
          </section>
        </HtmlTweaks>
      </div>
    </div>
  );
}

const NOTHING: [] = [];
/** Screen pixels `CanvasLabel` takes above a row: the row's own name, or that over its pages'. */
const NAMES_HEIGHT = { 1: 28, 2: 50 };

function viewFor(input: {
  readonly shot: Shot;
  readonly screen: Screen;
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

/** Takes the canvas to `view`, and leaves it alone while that is null. */
function CanvasCamera({
  view,
}: {
  readonly view: { readonly x: number; readonly y: number; readonly zoom: number } | null;
}) {
  const flow = useReactFlow();
  const still = useMediaQuery("(prefers-reduced-motion: reduce)");
  const placed = useRef(false);
  const { x = 0, y = 0, zoom = 0 } = view ?? {};
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves the canvas library's camera, which the user's own panning and zooming move too
  useEffect(() => {
    if (zoom === 0) return;
    void flow.setViewport({ x, y, zoom }, placed.current && !still ? { duration: 380 } : {});
    placed.current = true;
  }, [flow, still, x, y, zoom]);
  return null;
}

const zoomOf = ({ transform }: { readonly transform: readonly [number, number, number] }) =>
  transform[2];

/** Lets what must keep its size on screen follow the zoom without rendering it again. */
function ConstantSizes({ children }: { readonly children: ReactNode }) {
  const inverse = 1 / useViewportStore(zoomOf);
  const style: CSSProperties & Record<`--${string}`, string | number> = {
    "--canvas-inverse": inverse,
    "--canvas-line": `${inverse}px`,
    // Browsers round an outline down to whole pixels of the canvas.
    "--canvas-ring": `${Math.ceil(2 * inverse)}px`,
  };
  return <div style={style}>{children}</div>;
}

/** The dots keep their distance at every zoom; pages are what shows how large things are. */
function CanvasDots() {
  const inverse = 1 / useViewportStore(zoomOf);
  return (
    <Background
      variant={BackgroundVariant.Dots}
      gap={18 * inverse}
      size={1.5 * inverse}
      color="color-mix(in srgb, var(--muted-foreground) 32%, transparent)"
    />
  );
}

const CanvasBarDivider = () => <span aria-hidden className="mx-0.5 h-4 w-px bg-border" />;

function CanvasBar(props: {
  readonly onZoom: () => void;
  /** Of the pages' own size, so it says nothing while there are none. */
  readonly percent: boolean;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const flow = useReactFlow();
  const zoom = Math.round(useViewportStore(zoomOf) * 100);
  return (
    <div className="absolute bottom-2 left-1/2 z-5 flex w-max max-w-[calc(100%-1rem)] -translate-x-1/2 items-center gap-0.5 rounded-lg border bg-popover p-0.5 shadow-xs">
      <Button
        size="icon-xs"
        variant="ghost-muted"
        aria-label={gt`Zoom out`}
        onClick={() => {
          props.onZoom();
          void flow.zoomOut({ duration: 160 });
        }}
      >
        <MinusIcon />
      </Button>
      {props.percent ? (
        <span className="w-9 text-center text-xs text-muted-foreground tabular-nums">{zoom}%</span>
      ) : null}
      <Button
        size="icon-xs"
        variant="ghost-muted"
        aria-label={gt`Zoom in`}
        onClick={() => {
          props.onZoom();
          void flow.zoomIn({ duration: 160 });
        }}
      >
        <PlusIcon />
      </Button>
      {props.children}
    </div>
  );
}

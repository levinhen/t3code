import "@xyflow/react/dist/base.css";

import {
  Background,
  BackgroundVariant,
  ReactFlow,
  type ReactFlowInstance,
  useReactFlow,
  useViewportStore,
  ViewportPortal,
} from "@xyflow/react";
import { T, useGT } from "gt-react";
import { MinusIcon, PlusIcon, SquareDashedMousePointerIcon } from "lucide-react";
import {
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";

import { useMediaQuery } from "~/hooks/useMediaQuery";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";

import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { Rect } from "./designCanvasLayout";

const MIN_ZOOM = 0.04;
/** Less movement than this is a click. */
const DRAG_THRESHOLD = 4;
/** Below this everything at once is too small to open on. */
export const SMALLEST_OVERVIEW = 0.1;

export interface CanvasScreen {
  readonly width: number;
  readonly height: number;
}

const NOTHING: [] = [];

interface Point {
  readonly x: number;
  readonly y: number;
}

const rectBetween = (a: Point, b: Point): Rect => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  width: Math.abs(a.x - b.x),
  height: Math.abs(a.y - b.y),
});

/** Dragging a box around pages, which Shift does without turning it on. */
export interface CanvasBoxing {
  readonly on: boolean;
  readonly onChange: (on: boolean) => void;
  /** The box, in the canvas's own pixels. */
  readonly onBox: (box: Rect) => void;
}

/** A canvas the user moves around in, with what floats over it and the bar that zooms it. */
export function CanvasStage(props: {
  readonly label: string;
  readonly onScreen: (screen: CanvasScreen) => void;
  /** Where the camera goes; null leaves it where the user moved it. */
  readonly view: CanvasView;
  readonly onMoved: () => void;
  readonly onBackground: () => void;
  /** Null while there are no pages to select. */
  readonly boxing: CanvasBoxing | null;
  /** Null where Escape has nothing to leave. */
  readonly onEscape: (() => void) | null;
  /** Of the pages' own size, so it says nothing while there are none. */
  readonly percent: boolean;
  /** After the zoom buttons. */
  readonly bar: ReactNode;
  /** Over the canvas, at its own size. */
  readonly overlay: ReactNode;
  readonly children: ReactNode;
}) {
  const { boxing } = props;
  const flowRef = useRef<Pick<ReactFlowInstance, "screenToFlowPosition"> | null>(null);
  /** Where the pointer went down to draw a box, and whether it moved far enough for one. */
  const dragRef = useRef<{ readonly from: Point; readonly drawing: boolean } | null>(null);
  /** In window pixels. */
  const [box, setBox] = useState<{ readonly rect: Rect; readonly origin: Point } | null>(null);
  const endBox = (event: PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (drag === null) return;
    // Left for the click that follows, which would otherwise select what the box ended on.
    dragRef.current = drag.drawing ? drag : null;
    setBox(null);
    const flow = flowRef.current;
    if (!drag.drawing || flow === null || event.type !== "pointerup") return;
    boxing?.onBox(
      rectBetween(
        flow.screenToFlowPosition(drag.from),
        flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }),
      ),
    );
  };
  return (
    <section
      ref={(element) => {
        if (element === null) return;
        return observeResize(element, () => {
          const { clientWidth, clientHeight } = element;
          // Nothing to fit while the conversation covers it.
          if (clientWidth > 0 && clientHeight > 0) {
            props.onScreen({ width: clientWidth, height: clientHeight });
          }
        });
      }}
      aria-label={props.label}
      className={cn(
        "relative min-h-0 min-w-0 flex-1 bg-muted/40",
        boxing?.on && "cursor-crosshair touch-none select-none",
      )}
      onPointerDownCapture={(event) => {
        dragRef.current = null;
        if (
          boxing === null ||
          !(boxing.on || event.shiftKey) ||
          event.button !== 0 ||
          !(event.target instanceof Element && event.target.closest(".react-flow__renderer"))
        )
          return;
        // Keeps the canvas library from moving the canvas instead.
        event.preventDefault();
        event.stopPropagation();
        dragRef.current = { from: { x: event.clientX, y: event.clientY }, drawing: false };
      }}
      onPointerMove={(event) => {
        const drag = dragRef.current;
        if (drag === null || event.buttons === 0) return;
        const rect = rectBetween(drag.from, { x: event.clientX, y: event.clientY });
        if (!drag.drawing) {
          if (Math.max(rect.width, rect.height) < DRAG_THRESHOLD) return;
          dragRef.current = { ...drag, drawing: true };
          event.currentTarget.setPointerCapture(event.pointerId);
        }
        setBox({ rect, origin: event.currentTarget.getBoundingClientRect() });
      }}
      onPointerUp={endBox}
      onPointerCancel={endBox}
      onClickCapture={(event) => {
        if (dragRef.current?.drawing !== true) return;
        dragRef.current = null;
        event.preventDefault();
        event.stopPropagation();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || props.onEscape === null) return;
        event.stopPropagation();
        props.onEscape();
      }}
    >
      <ReactFlow
        nodes={NOTHING}
        edges={NOTHING}
        minZoom={MIN_ZOOM}
        maxZoom={2}
        panOnDrag={boxing?.on !== true}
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
          if (event !== null && props.view !== null) props.onMoved();
        }}
        onInit={(flow) => {
          flowRef.current = flow;
        }}
        onPaneClick={props.onBackground}
      >
        <CanvasDots />
        <CanvasCamera view={props.view} />
        <ViewportPortal>
          <ConstantSizes>{props.children}</ConstantSizes>
        </ViewportPortal>
        {props.overlay}
        <CanvasBar onZoom={props.onMoved} percent={props.percent} boxing={boxing}>
          {props.bar}
        </CanvasBar>
      </ReactFlow>
      {box === null ? null : (
        <div
          aria-hidden
          className="pointer-events-none absolute z-5 rounded-xs border border-primary bg-primary/10"
          style={{
            left: box.rect.x - box.origin.x,
            top: box.rect.y - box.origin.y,
            width: box.rect.width,
            height: box.rect.height,
          }}
        />
      )}
    </section>
  );
}

export type CanvasView = { readonly x: number; readonly y: number; readonly zoom: number } | null;

/** Takes the canvas to `view`, and leaves it alone while that is null. */
function CanvasCamera({ view }: { readonly view: CanvasView }) {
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

export const CanvasBarDivider = () => <span aria-hidden className="mx-0.5 h-4 w-px bg-border" />;

function CanvasBar(props: {
  readonly onZoom: () => void;
  /** Of the pages' own size, so it says nothing while there are none. */
  readonly percent: boolean;
  readonly boxing: CanvasBoxing | null;
  readonly children: ReactNode;
}) {
  const { boxing } = props;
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
      {boxing === null ? null : (
        <>
          <CanvasBarDivider />
          <SharedTooltipTrigger
            label={<T>Drag a box around pages to select them. Shift-drag does it at any time.</T>}
            render={
              <Button
                size="xs"
                variant="ghost"
                aria-pressed={boxing.on}
                data-pressed={boxing.on || undefined}
                onClick={() => boxing.onChange(!boxing.on)}
              />
            }
          >
            <SquareDashedMousePointerIcon />
            <T context="button: dragging on the canvas then draws a box that selects pages">
              Box select
            </T>
          </SharedTooltipTrigger>
        </>
      )}
      {props.children}
    </div>
  );
}

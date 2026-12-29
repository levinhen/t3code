import "@xyflow/react/dist/base.css";

import type { MachineStateProgress } from "@t3tools/client-runtime/workflowMachine";
import type { WorkflowRunTone } from "@t3tools/client-runtime/workflows";
import type { WorkflowMachine, WorkflowMachineEndOutcome, WorkflowMachineState } from "@t3tools/contracts/workflowMachine";
import {
  Background,
  BackgroundVariant,
  Handle,
  MarkerType,
  MiniMap,
  Panel,
  Position,
  ReactFlow,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
  type ReactFlowInstance,
} from "@xyflow/react";
import { useGT } from "gt-react";
import {
  BotIcon,
  BracesIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDotIcon,
  CodeXmlIcon,
  FlagIcon,
  GitBranchIcon,
  HourglassIcon,
  LogOutIcon,
  Maximize2Icon,
  MessageCircleQuestionIcon,
  MinusIcon,
  MoonIcon,
  OctagonXIcon,
  PlayIcon,
  PlusIcon,
  RedoDotIcon,
  RepeatIcon,
  ScanIcon,
  SkipForwardIcon,
  SplitIcon,
  WorkflowIcon,
  XIcon,
} from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { useMediaQuery } from "../../hooks/useMediaQuery";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Dialog, DialogPopup } from "../ui/dialog";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  branchArmHandle,
  branchArmOffset,
  canvasNodeOrigin,
  canvasRunPath,
  initialCanvasViewport,
  layoutWorkflowCanvas,
  READABLE_ZOOM,
  withoutCode,
  type CanvasLayout,
  type CanvasNodeData,
} from "./workflowCanvas.logic";

type Tone = WorkflowRunTone | "unvisited";

type FlowData = {
  readonly node: CanvasNodeData;
  /** Null when no run is drawn on the machine. */
  readonly tone: Tone | null;
  readonly count: number;
  readonly onPick: (() => void) | null;
};

type FlowNode = Node<FlowData, CanvasNodeData["kind"]>;

export interface WorkflowCanvasProps {
  readonly machine: WorkflowMachine;
  /** The states a run went through; without it the machine is drawn as its file reads. */
  readonly progress?: ReadonlyMap<WorkflowMachineState, MachineStateProgress>;
  /** How the run ended, when it has. */
  readonly ended?: WorkflowMachineEndOutcome | null;
  /** Picking anything the file has a line for, such as a state or a branch. */
  readonly onLine?: (line: number) => void;
  /** Picking a state the run went through. */
  readonly onState?: (state: WorkflowMachineState, progress: MachineStateProgress) => void;
  /** The tallest the canvas grows in place before it scrolls. */
  readonly maxHeight?: number;
  readonly className?: string;
}

const MIN_HEIGHT = 150;
const EXPANDED_READABLE_ZOOM = 0.45;
const VERTICAL_ROOM = 56;

/**
 * A workflow's machine on a canvas that pans and zooms, with a button that opens it larger.
 * Kept in its own chunk: the canvas library only loads where a machine is drawn.
 */
export default function WorkflowCanvas(props: WorkflowCanvasProps) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const layout = layoutWorkflowCanvas(props.machine.body);
  const height = Math.round(
    Math.min(props.maxHeight ?? 300, Math.max(MIN_HEIGHT, layout.height + VERTICAL_ROOM)),
  );
  return (
    <>
      <div
        role="group"
        aria-label={gt`States of ${{ name: props.machine.workflow }}`}
        className={cn("relative w-full overflow-hidden", props.className)}
        style={{ height }}
      >
        <CanvasFlow {...props} layout={layout} onExpand={() => setExpanded(true)} />
      </div>
      {expanded ? (
        <Dialog open onOpenChange={(open) => !open && setExpanded(false)}>
          <DialogPopup
            variant="media"
            aria-label={props.machine.workflow}
            showCloseButton={false}
            bottomStickOnMobile={false}
            className="row-start-1"
          >
            <div className="flex h-[min(88vh,calc(100vh-96px))] w-[min(94vw,1600px)] flex-col overflow-hidden rounded-xl bg-background shadow-2xl ring-1 ring-border/70">
              <div className="flex shrink-0 items-center gap-2 border-b px-4 py-2.5">
                <WorkflowIcon aria-hidden className="size-4 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate text-sm font-medium">
                  {props.machine.workflow}
                </span>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt({ context: "button, closes the dialog" })`Close`}
                  onClick={() => setExpanded(false)}
                >
                  <XIcon />
                </Button>
              </div>
              <div className="relative min-h-0 flex-1">
                <CanvasFlow {...props} layout={layout} expanded />
              </div>
            </div>
          </DialogPopup>
        </Dialog>
      ) : null}
    </>
  );
}

function CanvasFlow({
  layout,
  progress,
  ended = null,
  onLine,
  onState,
  expanded = false,
  onExpand,
}: WorkflowCanvasProps & {
  readonly layout: CanvasLayout;
  readonly expanded?: boolean;
  readonly onExpand?: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  // On a touch screen a drag in place scrolls the page; the canvas pans once opened larger.
  const touch = useMediaQuery({ pointer: "coarse" });
  const still = !expanded && touch;
  const path =
    progress === undefined ? null : canvasRunPath(layout, (state) => progress.has(state), ended);
  const pickFor = (node: CanvasNodeData): (() => void) | null => {
    if (progress !== undefined) {
      if (node.kind !== "state" || onState === undefined) return null;
      const ran = progress.get(node.state);
      return ran === undefined ? null : () => onState(node.state, ran);
    }
    const line = node.kind === "start" ? null : node.kind === "state" ? node.state.line : node.line;
    return line === null || onLine === undefined ? null : () => onLine(line);
  };
  const nodes: FlowNode[] = layout.nodes.map((node) => {
    const ran = node.data.kind === "state" ? progress?.get(node.data.state) : undefined;
    const tone: Tone | null =
      path === null
        ? null
        : ran !== undefined
          ? ran.tone
          : path.nodes.has(node.id)
            ? "done"
            : "unvisited";
    return {
      id: node.id,
      type: node.data.kind,
      position: { x: node.x, y: node.y },
      width: node.width,
      height: node.height,
      // The library mutes nodes that can't be selected or dragged; these are picked and hovered.
      style: { pointerEvents: "all" },
      ...(node.parentId === null ? {} : { parentId: node.parentId, extent: "parent" as const }),
      data: { node: node.data, tone, count: ran?.steps.length ?? 0, onPick: pickFor(node.data) },
    };
  });
  const edges: Edge[] = layout.edges.map((edge) => {
    const taken = path?.edges.has(edge.id) ?? null;
    const stroke =
      taken === false
        ? "color-mix(in srgb, var(--muted-foreground) 35%, transparent)"
        : taken === true
          ? "color-mix(in srgb, var(--foreground) 60%, transparent)"
          : "color-mix(in srgb, var(--muted-foreground) 60%, transparent)";
    return {
      id: edge.id,
      source: edge.source,
      target: edge.target,
      ...(edge.sourceHandle === null ? {} : { sourceHandle: edge.sourceHandle }),
      style: {
        stroke,
        strokeWidth: taken === true ? 1.75 : 1.25,
        ...(taken === false ? { strokeDasharray: "4 4" } : {}),
      },
      markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14, color: stroke },
    };
  });
  // The state a run is at, kept in view the first time the canvas shows.
  const live = layout.nodes.find((node) => {
    if (node.data.kind !== "state") return false;
    const tone = progress?.get(node.data.state)?.tone;
    return tone === "input" || tone === "working" || tone === "failed";
  });
  const place = (instance: ReactFlowInstance<FlowNode>) => {
    const element = box.current;
    if (element === null) return;
    const origin = live === undefined ? null : canvasNodeOrigin(layout, live.id);
    const focus =
      origin === null || live === undefined
        ? null
        : { x: origin.x + live.width / 2, y: origin.y + live.height / 2 };
    void instance.setViewport(
      initialCanvasViewport(
        layout,
        { width: element.clientWidth, height: element.clientHeight },
        focus,
        // Opened larger, the whole machine is the point; in place, names stay readable.
        expanded ? EXPANDED_READABLE_ZOOM : READABLE_ZOOM,
      ),
    );
  };
  return (
    <div ref={box} className="absolute inset-0">
      <ReactFlow<FlowNode>
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        onInit={place}
        zIndexMode="auto"
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        edgesFocusable={false}
        zoomOnDoubleClick={false}
        // In place, the wheel scrolls the page and a pinch zooms; opened larger, the wheel zooms.
        zoomOnScroll={expanded}
        preventScrolling={expanded}
        panOnDrag={!still}
        zoomOnPinch={!still}
        minZoom={0.25}
        maxZoom={1.75}
        proOptions={{ hideAttribution: true }}
        className="[--xy-edge-stroke:var(--muted-foreground)]"
      >
        <Background
          variant={BackgroundVariant.Dots}
          gap={16}
          size={1}
          color="color-mix(in srgb, var(--muted-foreground) 30%, transparent)"
        />
        {expanded ? (
          <MiniMap<FlowNode>
            pannable
            zoomable
            bgColor="var(--card)"
            maskColor="color-mix(in srgb, var(--background) 55%, transparent)"
            nodeColor={(node) =>
              node.data.node.kind === "group"
                ? "transparent"
                : "color-mix(in srgb, var(--muted-foreground) 45%, transparent)"
            }
            nodeStrokeColor="color-mix(in srgb, var(--muted-foreground) 45%, transparent)"
            className="overflow-hidden rounded-lg border"
          />
        ) : null}
        <CanvasControls onExpand={onExpand} onReset={(instance) => place(instance)} />
      </ReactFlow>
    </div>
  );
}

function CanvasControls({
  onExpand,
  onReset,
}: {
  readonly onExpand: (() => void) | undefined;
  readonly onReset: (instance: ReactFlowInstance<FlowNode>) => void;
}) {
  const gt = useGT();
  const flow = useReactFlow<FlowNode>();
  return (
    <Panel
      position="bottom-left"
      className="m-2! flex items-center gap-0.5 rounded-lg border bg-popover p-0.5 shadow-xs"
    >
      <Button
        size="icon-xs"
        variant="ghost-muted"
        aria-label={gt`Zoom out`}
        onClick={() => void flow.zoomOut()}
      >
        <MinusIcon />
      </Button>
      <Button
        size="icon-xs"
        variant="ghost-muted"
        aria-label={gt`Zoom in`}
        onClick={() => void flow.zoomIn()}
      >
        <PlusIcon />
      </Button>
      <Button
        size="icon-xs"
        variant="ghost-muted"
        aria-label={gt({ context: "show a whole workflow diagram again" })`Reset view`}
        onClick={() => onReset(flow)}
      >
        <ScanIcon />
      </Button>
      {onExpand === undefined ? null : (
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt({ context: "open a workflow diagram larger" })`Open larger`}
          onClick={onExpand}
        >
          <Maximize2Icon />
        </Button>
      )}
    </Panel>
  );
}

const KIND_ICON: Record<WorkflowMachineState["kind"], typeof BotIcon> = {
  step: CodeXmlIcon,
  agent: BotIcon,
  ask: MessageCircleQuestionIcon,
  sleep: MoonIcon,
  wait: HourglassIcon,
  invoke: WorkflowIcon,
  code: BracesIcon,
};

const KIND_TILE: Record<WorkflowMachineState["kind"], string> = {
  step: "bg-sky-500/12 text-sky-600 dark:text-sky-300",
  agent: "bg-violet-500/12 text-violet-600 dark:text-violet-300",
  ask: "bg-amber-500/14 text-amber-600 dark:text-amber-300",
  sleep: "bg-indigo-500/12 text-indigo-600 dark:text-indigo-300",
  wait: "bg-slate-500/14 text-slate-600 dark:text-slate-300",
  invoke: "bg-emerald-500/12 text-emerald-600 dark:text-emerald-300",
  code: "bg-zinc-500/14 text-zinc-600 dark:text-zinc-300",
};

// The timeline's colours: blue for work under way, amber for a person's turn, done is quiet.
const TONE_CARD: Record<Tone, string> = {
  done: "border-border",
  working: "border-info/70 ring-3 ring-info/20",
  input: "border-warning/70 ring-3 ring-warning/20",
  quiet: "border-muted-foreground/50",
  failed: "border-destructive/70 ring-3 ring-destructive/15",
  unvisited: "border-dashed border-border opacity-55",
};

const TONE_MARK: Record<WorkflowRunTone, { icon: typeof BotIcon; className: string }> = {
  done: { icon: CircleCheckIcon, className: "text-success-foreground" },
  working: { icon: CircleDotIcon, className: "text-info-foreground" },
  input: { icon: CircleAlertIcon, className: "text-warning-foreground" },
  quiet: { icon: HourglassIcon, className: "text-muted-foreground" },
  failed: { icon: OctagonXIcon, className: "text-destructive" },
};

/** A node's box: a button when picking it does something. */
function NodeBox({
  data,
  title,
  detail = null,
  className,
  children,
}: {
  readonly data: FlowData;
  /** What the node is, first in its tooltip and its accessible name. */
  readonly title: string;
  /** The rest, smaller under it: what the file says, how often it ran. */
  readonly detail?: string | null;
  readonly className: string;
  readonly children: ReactNode;
}) {
  const shared = cn(
    "relative size-full text-start text-card-foreground",
    data.tone === null ? null : TONE_CARD[data.tone],
    className,
  );
  const name = detail === null ? title : `${title} · ${detail}`;
  return (
    <SharedTooltipTrigger
      label={
        <span className="flex flex-col gap-0.5">
          <span className="font-medium">{title}</span>
          {detail === null ? null : (
            <span className="whitespace-pre-line text-muted-foreground">{detail}</span>
          )}
        </span>
      }
      render={
        data.onPick === null ? (
          <div className={shared} />
        ) : (
          <button
            type="button"
            aria-label={name}
            onClick={data.onPick}
            className={cn(
              shared,
              "cursor-pointer transition-colors hover:border-foreground/35 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none",
            )}
          />
        )
      }
    >
      {children}
    </SharedTooltipTrigger>
  );
}

const HANDLE = "size-1.5! min-h-0! min-w-0! rounded-full border-0! bg-muted-foreground/50!";

function Ports({ source = true }: { readonly source?: boolean }) {
  return (
    <>
      <Handle type="target" position={Position.Left} isConnectable={false} className={HANDLE} />
      {source ? (
        <Handle type="source" position={Position.Right} isConnectable={false} className={HANDLE} />
      ) : null}
    </>
  );
}

function useKindWord() {
  const gt = useGT();
  return (kind: WorkflowMachineState["kind"]) =>
    ({
      step: gt({ context: "kind of workflow state" })`Code step`,
      agent: gt({ context: "kind of workflow state" })`Agent`,
      ask: gt({ context: "kind of workflow state" })`Question`,
      sleep: gt({ context: "kind of workflow state" })`Sleep`,
      wait: gt({ context: "kind of workflow state" })`Wait`,
      invoke: gt({ context: "kind of workflow state" })`Another workflow`,
      code: gt({ context: "kind of workflow state" })`Function with steps`,
    })[kind];
}

function StateNode({ data }: NodeProps<FlowNode>) {
  const gt = useGT();
  const kindWord = useKindWord();
  if (data.node.kind !== "state") return null;
  const { state } = data.node;
  const Icon = KIND_ICON[state.kind];
  const mark = data.tone === null || data.tone === "unvisited" ? null : TONE_MARK[data.tone];
  const what =
    state.child === undefined
      ? kindWord(state.kind)
      : gt({ context: "a workflow state that runs another workflow, named" })`Runs ${{
          workflow: state.child.slice(state.child.lastIndexOf("/") + 1),
        }}`;
  const detail = [
    state.label === undefined ? null : state.name,
    what,
    data.count > 1 ? gt`ran ${{ count: data.count }} times` : null,
  ]
    .filter((part) => part !== null)
    .join(" · ");
  return (
    <>
      <Ports />
      <NodeBox
        data={data}
        title={state.label ?? state.name}
        detail={detail}
        className="flex items-center gap-2.5 rounded-xl border bg-card px-2.5 shadow-xs"
      >
        {state.kind === "invoke" ? (
          // A card with another behind it: a state that is a whole workflow of its own.
          <span
            aria-hidden
            className="absolute inset-0 -z-10 translate-x-1 translate-y-1 rounded-xl border bg-card"
          />
        ) : null}
        <span
          className={cn(
            "flex size-8 shrink-0 items-center justify-center rounded-lg",
            KIND_TILE[state.kind],
          )}
        >
          <Icon aria-hidden className="size-4" />
        </span>
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-xs leading-4 font-medium",
            state.label === undefined && "font-mono",
          )}
        >
          {state.label ?? state.name}
        </span>
        {mark === null ? null : (
          <mark.icon aria-hidden className={cn("size-3.5 shrink-0", mark.className)} />
        )}
        {data.count > 1 ? (
          <span className="absolute -top-2 -right-2 rounded-full border bg-background px-1.5 text-4xs leading-4 text-muted-foreground tabular-nums">
            ×{data.count}
          </span>
        ) : null}
      </NodeBox>
    </>
  );
}

function StartNode({ data }: NodeProps<FlowNode>) {
  const gt = useGT();
  const word = gt({ context: "where a workflow run begins" })`Start`;
  return (
    <>
      <Handle type="source" position={Position.Right} isConnectable={false} className={HANDLE} />
      <NodeBox
        data={data}
        title={word}
        className="flex items-center justify-center gap-1.5 rounded-full border border-primary/40 bg-primary/10 text-xs font-medium text-primary"
      >
        <PlayIcon aria-hidden className="size-3 fill-current" />
        {word}
      </NodeBox>
    </>
  );
}

const END_LOOK: Record<WorkflowMachineEndOutcome, { icon: typeof BotIcon; className: string }> = {
  done: { icon: FlagIcon, className: "text-foreground" },
  stop: { icon: OctagonXIcon, className: "text-destructive" },
  skip: { icon: SkipForwardIcon, className: "text-muted-foreground" },
  break: { icon: LogOutIcon, className: "text-muted-foreground" },
  continue: { icon: RedoDotIcon, className: "text-muted-foreground" },
};

function EndNode({ data }: NodeProps<FlowNode>) {
  const gt = useGT();
  if (data.node.kind !== "end") return null;
  const { outcome, detail } = data.node;
  const word = {
    done: gt({ context: "how a workflow run ended" })`Finished`,
    stop: gt({ context: "how a workflow run ended" })`Stopped`,
    skip: gt({ context: "how a workflow run ended" })`Skipped`,
    break: gt({ context: "a workflow leaves the loop it is in" })`Leaves the loop`,
    continue: gt({ context: "a workflow goes round its loop again" })`Next round`,
  }[outcome];
  const look = END_LOOK[outcome];
  return (
    <>
      <Ports source={false} />
      <NodeBox
        data={data}
        title={word}
        detail={detail}
        className="flex items-center gap-1.5 rounded-full border bg-card px-3 text-xs shadow-xs"
      >
        <look.icon aria-hidden className={cn("size-3.5 shrink-0", look.className)} />
        <span className="shrink-0 font-medium">{word}</span>
        {detail === null ? null : (
          <span className="min-w-0 truncate text-muted-foreground">{withoutCode(detail)}</span>
        )}
      </NodeBox>
    </>
  );
}

function BranchNode({ data }: NodeProps<FlowNode>) {
  const gt = useGT();
  if (data.node.kind !== "branch") return null;
  const { arms } = data.node;
  const otherwise = gt({
    context: "the way a workflow takes when no condition before it holds",
  })`otherwise`;
  const title = gt({ context: "a point where a workflow takes one of several ways" })`Condition`;
  const detail = arms
    .map((arm) =>
      arm.condition === null
        ? otherwise
        : arm.label === null
          ? arm.condition
          : `${arm.label}: ${arm.condition}`,
    )
    .join("\n");
  return (
    <>
      <Handle type="target" position={Position.Left} isConnectable={false} className={HANDLE} />
      {arms.map((_, index) => (
        <Handle
          // oxlint-disable-next-line react/no-array-index-key -- a branch's ways are fixed by its file and named by place.
          key={index}
          id={branchArmHandle(index)}
          type="source"
          position={Position.Right}
          isConnectable={false}
          className={HANDLE}
          style={{ top: branchArmOffset(index) }}
        />
      ))}
      <NodeBox
        data={data}
        title={title}
        detail={detail}
        className="flex flex-col rounded-xl border bg-card shadow-xs"
      >
        <span className="flex h-7 shrink-0 items-center gap-1.5 border-b px-2.5 text-3xs tracking-wide text-muted-foreground uppercase">
          <GitBranchIcon aria-hidden className="size-3" />
          {title}
        </span>
        {arms.map((arm, index) => (
          <span
            // oxlint-disable-next-line react/no-array-index-key -- a branch's ways are fixed by its file and named by place.
            key={index}
            className={cn(
              "flex h-6 shrink-0 items-center truncate px-2.5 text-2xs",
              arm.condition === null
                ? "text-muted-foreground italic"
                : arm.label === null && "font-mono",
            )}
          >
            <span className="truncate">{arm.label ?? arm.condition ?? otherwise}</span>
          </span>
        ))}
      </NodeBox>
    </>
  );
}

function GroupNode({ data }: NodeProps<FlowNode>) {
  const gt = useGT();
  if (data.node.kind !== "group") return null;
  const { group, condition, label } = data.node;
  const Icon = group === "loop" ? RepeatIcon : SplitIcon;
  const word =
    group === "loop"
      ? gt({ context: "a part of a workflow that repeats" })`Loop`
      : group === "each"
        ? gt({ context: "a workflow step run once for every item of a list, at once" })`each item`
        : gt({ context: "workflow steps that run at the same time" })`In parallel`;
  const shown = label ?? condition;
  return (
    <>
      <Ports />
      <NodeBox
        data={data}
        title={shown === null ? word : `${word} · ${shown}`}
        detail={label === null ? null : condition}
        className="rounded-2xl border border-dashed border-muted-foreground/35 bg-muted/40"
      >
        <span className="absolute top-0 right-0 left-0 flex h-8 items-center gap-1.5 px-3 text-2xs text-muted-foreground">
          <Icon aria-hidden className="size-3.5 shrink-0" />
          <span className="shrink-0 font-medium">{word}</span>
          {shown === null ? null : (
            <span
              className={cn("min-w-0 truncate text-foreground/80", label === null && "font-mono")}
            >
              {shown}
            </span>
          )}
        </span>
      </NodeBox>
    </>
  );
}

const NODE_TYPES = {
  start: StartNode,
  end: EndNode,
  state: StateNode,
  branch: BranchNode,
  group: GroupNode,
};

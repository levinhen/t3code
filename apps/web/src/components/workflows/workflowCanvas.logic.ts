import dagre from "@dagrejs/dagre";
import type { WorkflowMachineEndOutcome, WorkflowMachineNode, WorkflowMachineState } from "@t3tools/contracts/workflowMachine";

// A workflow's machine as a node graph: each state is a node, a branch is one node with an exit
// per way, and a loop or parallel block is a group holding its own nodes. Groups are laid out
// inside out, so every edge joins two nodes of the same group and the graph dagre sees has no
// cycles.

const STATE_WIDTH = 188;
const STATE_HEIGHT = 50;
const PILL_HEIGHT = 30;
const START_WIDTH = 76;
const END_WIDTH = 120;
const END_DETAIL_WIDTH = 168;
const BRANCH_WIDTH = 208;
const BRANCH_HEADER = 28;
const BRANCH_ROW = 24;
const BRANCH_FOOT = 6;
const GROUP_HEADER = 32;
const GROUP_PAD = 14;
const EMPTY_GROUP_WIDTH = 132;
const EMPTY_GROUP_BODY = 20;
const RANK_GAP = 44;
const NODE_GAP = 18;

export type CanvasNodeData =
  | { readonly kind: "start" }
  | {
      readonly kind: "end";
      readonly outcome: WorkflowMachineEndOutcome;
      readonly detail: string | null;
      /** Null for the end every run reaches by finishing its code. */
      readonly line: number | null;
    }
  | { readonly kind: "state"; readonly state: WorkflowMachineState }
  | {
      readonly kind: "branch";
      readonly line: number;
      /** In the order they are tried; a null condition is the way taken when no other is. */
      readonly arms: ReadonlyArray<{
        readonly condition: string | null;
        readonly label: string | null;
      }>;
    }
  | {
      readonly kind: "group";
      readonly group: "loop" | "parallel" | "each";
      /** A loop's condition, as written. */
      readonly condition: string | null;
      readonly label: string | null;
      readonly line: number;
    };

interface CanvasNode {
  readonly id: string;
  /** The group it is drawn in; its position is from that group's top left. */
  readonly parentId: string | null;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly data: CanvasNodeData;
}

interface CanvasEdge {
  readonly id: string;
  readonly source: string;
  /** A branch's way, as `arm-<index>`. */
  readonly sourceHandle: string | null;
  readonly target: string;
}

export interface CanvasLayout {
  readonly width: number;
  readonly height: number;
  /** A group always comes before the nodes in it. */
  readonly nodes: ReadonlyArray<CanvasNode>;
  readonly edges: ReadonlyArray<CanvasEdge>;
}

export const branchArmHandle = (index: number) => `arm-${index}`;

/** Where a branch's way leaves its node, from the node's top. */
export const branchArmOffset = (index: number) =>
  BRANCH_HEADER + BRANCH_ROW * index + BRANCH_ROW / 2;

interface Draft {
  readonly id: string;
  readonly parentId: string | null;
  readonly data: CanvasNodeData;
  width: number;
  height: number;
  x: number;
  y: number;
}

interface Exit {
  readonly node: string;
  readonly handle: string | null;
}

/** A run of nodes: where the flow enters it (null when it is empty) and where it leaves. */
interface Piece {
  readonly entry: string | null;
  readonly exits: ReadonlyArray<Exit>;
}

export function layoutWorkflowCanvas(body: ReadonlyArray<WorkflowMachineNode>): CanvasLayout {
  const drafts: Draft[] = [];
  const edges: CanvasEdge[] = [];
  const add = (id: string, parentId: string | null, data: CanvasNodeData, width = 0, height = 0) =>
    drafts.push({ id, parentId, data, width, height, x: 0, y: 0 });
  const connect = (from: ReadonlyArray<Exit>, target: string) => {
    for (const exit of from) {
      edges.push({
        id: `${exit.node}:${exit.handle ?? ""}>${target}`,
        source: exit.node,
        sourceHandle: exit.handle,
        target,
      });
    }
  };

  const sequence = (
    nodes: ReadonlyArray<WorkflowMachineNode>,
    prefix: string,
    parentId: string | null,
  ): Piece => {
    let entry: string | null = null;
    let exits: ReadonlyArray<Exit> = [];
    for (const [index, node] of nodes.entries()) {
      const piece = item(node, `${prefix}.${index}`, parentId);
      if (piece.entry === null) continue;
      if (entry === null) entry = piece.entry;
      else connect(exits, piece.entry);
      // After a way out of the run, what follows is still drawn, with nothing leading to it.
      exits = piece.exits;
    }
    return { entry, exits };
  };

  const item = (node: WorkflowMachineNode, id: string, parentId: string | null): Piece => {
    switch (node.type) {
      case "state":
        add(id, parentId, { kind: "state", state: node }, STATE_WIDTH, STATE_HEIGHT);
        return { entry: id, exits: [{ node: id, handle: null }] };
      case "end": {
        const detail = node.detail ?? null;
        add(
          id,
          parentId,
          { kind: "end", outcome: node.outcome, detail, line: node.line },
          detail === null ? END_WIDTH : END_DETAIL_WIDTH,
          PILL_HEIGHT,
        );
        return { entry: id, exits: [] };
      }
      case "branch": {
        add(
          id,
          parentId,
          {
            kind: "branch",
            line: node.line,
            arms: node.arms.map((arm) => ({ condition: arm.condition, label: arm.label ?? null })),
          },
          BRANCH_WIDTH,
          BRANCH_HEADER + BRANCH_ROW * node.arms.length + BRANCH_FOOT,
        );
        const exits: Exit[] = [];
        node.arms.forEach((arm, index) => {
          const way = { node: id, handle: branchArmHandle(index) };
          const piece = sequence(arm.body, `${id}.${index}`, parentId);
          if (piece.entry === null) {
            exits.push(way);
            return;
          }
          connect([way], piece.entry);
          exits.push(...piece.exits);
        });
        return { entry: id, exits };
      }
      case "loop": {
        add(id, parentId, {
          kind: "group",
          group: "loop",
          condition: node.condition,
          label: node.label ?? null,
          line: node.line,
        });
        sequence(node.body, id, id);
        return { entry: id, exits: [{ node: id, handle: null }] };
      }
      case "parallel": {
        add(id, parentId, {
          kind: "group",
          group: node.each ? "each" : "parallel",
          condition: null,
          label: null,
          line: node.line,
        });
        const arms = node.arms.map((arm, index) => sequence(arm, `${id}.${index}`, id));
        const goesOn =
          arms.length === 0 || arms.some((arm) => arm.entry === null || arm.exits.length > 0);
        return { entry: id, exits: goesOn ? [{ node: id, handle: null }] : [] };
      }
    }
  };

  add("start", null, { kind: "start" }, START_WIDTH, PILL_HEIGHT);
  const whole = sequence(body, "m", null);
  let last: ReadonlyArray<Exit> = [{ node: "start", handle: null }];
  if (whole.entry !== null) {
    connect(last, whole.entry);
    last = whole.exits;
  }
  if (last.length > 0) {
    add(
      "end",
      null,
      { kind: "end", outcome: "done", detail: null, line: null },
      END_WIDTH,
      PILL_HEIGHT,
    );
    connect(last, "end");
  }

  const byParent = new Map<string | null, Draft[]>();
  for (const draft of drafts) {
    byParent.set(draft.parentId, [...(byParent.get(draft.parentId) ?? []), draft]);
  }

  /** Places a group's nodes from its top left, sizing the groups among them first. */
  const place = (parentId: string | null): { width: number; height: number } => {
    const children = byParent.get(parentId) ?? [];
    for (const child of children) {
      if (child.data.kind !== "group") continue;
      const inner = place(child.id);
      child.width = Math.max(EMPTY_GROUP_WIDTH, inner.width + GROUP_PAD * 2);
      child.height = GROUP_HEADER + Math.max(EMPTY_GROUP_BODY, inner.height) + GROUP_PAD;
    }
    if (children.length === 0) return { width: 0, height: 0 };
    const graph = new dagre.graphlib.Graph();
    graph.setGraph({ rankdir: "LR", ranksep: RANK_GAP, nodesep: NODE_GAP, marginx: 0, marginy: 0 });
    graph.setDefaultEdgeLabel(() => ({}));
    const here = new Set(children.map((child) => child.id));
    for (const child of children) {
      graph.setNode(child.id, { width: child.width, height: child.height });
    }
    for (const edge of edges) {
      if (here.has(edge.source) && here.has(edge.target)) graph.setEdge(edge.source, edge.target);
    }
    dagre.layout(graph);
    for (const child of children) {
      const { x, y } = graph.node(child.id) as { x: number; y: number };
      child.x = x - child.width / 2;
      child.y = y - child.height / 2;
    }
    const left = Math.min(...children.map((child) => child.x));
    const top = Math.min(...children.map((child) => child.y));
    const offsetX = parentId === null ? 0 : GROUP_PAD;
    const offsetY = parentId === null ? 0 : GROUP_HEADER;
    for (const child of children) {
      child.x = Math.round(child.x - left + offsetX);
      child.y = Math.round(child.y - top + offsetY);
    }
    return {
      width: Math.max(...children.map((child) => child.x + child.width)) - offsetX,
      height: Math.max(...children.map((child) => child.y + child.height)) - offsetY,
    };
  };

  const size = place(null);
  const nodes: CanvasNode[] = [];
  const emit = (parentId: string | null) => {
    for (const draft of byParent.get(parentId) ?? []) {
      nodes.push({
        id: draft.id,
        parentId: draft.parentId,
        x: draft.x,
        y: draft.y,
        width: draft.width,
        height: draft.height,
        data: draft.data,
      });
      if (draft.data.kind === "group") emit(draft.id);
    }
  };
  emit(null);
  return { width: size.width, height: size.height, nodes, edges };
}

/** A node's top left on the canvas, adding up the groups it is in. */
export function canvasNodeOrigin(
  layout: CanvasLayout,
  id: string,
): { readonly x: number; readonly y: number } | null {
  const byId = new Map(layout.nodes.map((node) => [node.id, node]));
  let node = byId.get(id);
  if (node === undefined) return null;
  let x = 0;
  let y = 0;
  while (node !== undefined) {
    x += node.x;
    y += node.y;
    node = node.parentId === null ? undefined : byId.get(node.parentId);
  }
  return { x, y };
}

/**
 * Which nodes and edges a run went along, from the states it ran: a group counts when anything
 * in it ran, a branch when a way out of it did, and an edge when both its ends did. The end a
 * finished run reached counts when only one end with its outcome could have been.
 */
export function canvasRunPath(
  layout: CanvasLayout,
  ran: (state: WorkflowMachineState) => boolean,
  ended: WorkflowMachineEndOutcome | null = null,
): { readonly nodes: ReadonlySet<string>; readonly edges: ReadonlySet<string> } {
  const visited = new Set<string>(["start"]);
  for (const node of layout.nodes) {
    if (node.data.kind !== "state" || !ran(node.data.state)) continue;
    visited.add(node.id);
    let parent = node.parentId;
    while (parent !== null) {
      visited.add(parent);
      parent = layout.nodes.find((each) => each.id === parent)?.parentId ?? null;
    }
  }
  // Branches feed branches, so go until nothing changes; graphs are small.
  const branchesBack = () => {
    for (let changed = true; changed;) {
      changed = false;
      for (const edge of layout.edges) {
        const source = layout.nodes.find((node) => node.id === edge.source);
        if (source?.data.kind !== "branch" || visited.has(source.id)) continue;
        if (visited.has(edge.target)) {
          visited.add(source.id);
          changed = true;
        }
      }
    }
  };
  branchesBack();
  if (ended !== null) {
    // A branch counts as reached when what leads into it ran, though no way out of it did yet.
    const reached = (id: string): boolean =>
      visited.has(id) ||
      (layout.nodes.find((node) => node.id === id)?.data.kind === "branch" &&
        layout.edges.some((edge) => edge.target === id && reached(edge.source)));
    const ends = layout.nodes.filter(
      (node) =>
        node.data.kind === "end" &&
        node.data.outcome === ended &&
        layout.edges.some((edge) => edge.target === node.id && reached(edge.source)),
    );
    if (ends.length === 1) {
      visited.add(ends[0]!.id);
      branchesBack();
    }
  }
  const edges = new Set(
    layout.edges
      .filter((edge) => visited.has(edge.source) && visited.has(edge.target))
      .map((edge) => edge.id),
  );
  return { nodes: visited, edges };
}

interface CanvasViewport {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

/** Below this the names on nodes stop being readable, so a wide machine scrolls instead. */
export const READABLE_ZOOM = 0.7;
const VIEW_PAD = 20;

/**
 * The first view of a machine in a box: all of it when it fits at a readable size, else at a
 * readable size from its start, or centred on `focus` (the node a run is at).
 */
export function initialCanvasViewport(
  layout: Pick<CanvasLayout, "width" | "height">,
  box: { readonly width: number; readonly height: number },
  focus: { readonly x: number; readonly y: number } | null,
  readable = READABLE_ZOOM,
): CanvasViewport {
  const fit = Math.min(
    1,
    (box.width - VIEW_PAD * 2) / Math.max(1, layout.width),
    (box.height - VIEW_PAD * 2) / Math.max(1, layout.height),
  );
  if (fit >= readable) {
    return {
      x: (box.width - layout.width * fit) / 2,
      y: (box.height - layout.height * fit) / 2,
      zoom: fit,
    };
  }
  const zoom = Math.max(
    readable,
    Math.min(1, (box.height - VIEW_PAD * 2) / Math.max(1, layout.height)),
  );
  // Centred on the focus, but never pulled past either end of the machine.
  const along = (size: number, length: number, at: number | null) => {
    const fits = length * zoom <= size - VIEW_PAD * 2;
    if (fits) return (size - length * zoom) / 2;
    if (at === null) return VIEW_PAD;
    return Math.min(VIEW_PAD, Math.max(size - VIEW_PAD - length * zoom, size / 2 - at * zoom));
  };
  return {
    x: along(box.width, layout.width, focus?.x ?? null),
    y: along(box.height, layout.height, focus?.y ?? null),
    zoom,
  };
}

/** What a template fills in, `{expression}` in text as written, read as "…". */
export function withoutCode(text: string): string {
  let shown = "";
  let depth = 0;
  for (const char of text) {
    if (char === "{") {
      if (depth === 0) shown += "…";
      depth += 1;
    } else if (char === "}" && depth > 0) {
      depth -= 1;
    } else if (depth === 0) {
      shown += char;
    }
  }
  return shown;
}

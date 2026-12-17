import type { WorkflowRunNode, WorkflowRunTone } from "@t3tools/client-runtime/workflows";
import { workflowRunThumbnail } from "@t3tools/client-runtime/workflowRunThumbnail";

const BOX = { width: 88, height: 56 };

// The timeline's own colours: blue for work under way, amber for a person's turn, done is quiet.
const MARK: Record<WorkflowRunTone, string> = {
  done: "fill-muted-foreground/45",
  working: "fill-info",
  input: "fill-warning",
  quiet: "fill-background stroke-muted-foreground/60",
  failed: "fill-destructive",
};

/** The run's flow in miniature, as its row's thumbnail. The row's words say the same in text. */
export function WorkflowRunThumbnail({ node }: { readonly node: WorkflowRunNode }) {
  const { marks, rail, stacks, cutAt, goesOnFrom } = workflowRunThumbnail(node, BOX);
  const y = BOX.height / 2;
  return (
    <span
      aria-hidden
      className="block h-14 w-22 shrink-0 overflow-hidden rounded-md border border-border/70 bg-background"
    >
      <svg viewBox={`0 0 ${BOX.width} ${BOX.height}`} className="size-full">
        {cutAt === null ? null : (
          <line
            x1={0}
            x2={cutAt}
            y1={y}
            y2={y}
            strokeWidth={1.75}
            strokeDasharray="2 2"
            className="stroke-border"
          />
        )}
        {rail === null ? null : (
          <line
            x1={rail.from}
            x2={rail.to}
            y1={rail.y}
            y2={rail.y}
            strokeWidth={1.75}
            className="stroke-border"
          />
        )}
        {goesOnFrom === null ? null : (
          <line
            x1={goesOnFrom}
            x2={BOX.width}
            y1={y}
            y2={y}
            strokeWidth={1.75}
            strokeDasharray="2 2"
            className="stroke-border"
          />
        )}
        {stacks.map((stack) => (
          <line
            key={stack.x}
            x1={stack.x}
            x2={stack.x}
            y1={stack.top}
            y2={stack.bottom}
            strokeWidth={1.75}
            className="stroke-border"
          />
        ))}
        {marks.map((mark) => (
          <circle
            key={`${mark.x}:${mark.y}`}
            cx={mark.x}
            cy={mark.y}
            r={mark.quick ? 2.25 : 3.75}
            strokeWidth={1.5}
            className={MARK[mark.tone]}
          />
        ))}
      </svg>
    </span>
  );
}

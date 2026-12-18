import { splitsSurrogatePair } from "@t3tools/shared/assistantCitations";
import { createFileRoute } from "@tanstack/react-router";

import { readWorkflowPane } from "../components/workflows/workflowPane.logic";
import { WorkflowsPage, type WorkflowsSearch } from "../components/workflows/WorkflowsPage";

const sliceParam = (value: unknown) => {
  if (typeof value !== "string") return undefined;
  const sliced = value.slice(0, splitsSurrogatePair(value, 200) ? 199 : 200);
  return sliced.trim() ? sliced : undefined;
};

const readLine = (value: unknown) => {
  const line = typeof value === "string" ? Number(value) : value;
  return typeof line === "number" && Number.isSafeInteger(line) && line > 0 ? line : undefined;
};

export const Route = createFileRoute("/_chat/workflows")({
  validateSearch: (raw: Record<string, unknown>): WorkflowsSearch => ({
    // Always set so a number or blank in the URL cannot fall through from the unvalidated search.
    env: sliceParam(raw.env),
    run: sliceParam(raw.run),
    ...readWorkflowPane(raw.pane, raw.tab),
    ...(raw.definitions === true || raw.definitions === "true" ? { definitions: true } : {}),
    // Kept whole: a cut name would open, and save over, a different file.
    file: typeof raw.file === "string" && raw.file.trim() ? raw.file : undefined,
    line: readLine(raw.line),
    // Kept whole too: a cut name would match no workflow.
    edit: typeof raw.edit === "string" && raw.edit.trim() ? raw.edit : undefined,
    show: raw.show === "runs" || raw.show === "workflows" ? raw.show : undefined,
    create: raw.create === true || raw.create === "true" ? true : undefined,
  }),
  component: WorkflowsPage,
});

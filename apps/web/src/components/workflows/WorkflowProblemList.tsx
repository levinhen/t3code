import type { WorkflowDefinitionProblem } from "@t3tools/contracts/workflow";
import { T, Var } from "gt-react";

import { cn } from "../../lib/utils";

export function WorkflowProblemList({
  title,
  problems,
  className,
}: {
  readonly title: string;
  readonly problems: ReadonlyArray<WorkflowDefinitionProblem>;
  readonly className?: string;
}) {
  return (
    <div
      role="alert"
      className={cn("shrink-0 border-b bg-destructive/4 px-4 py-2 text-xs", className)}
    >
      <p className="font-medium text-destructive-foreground">{title}</p>
      <ul className="mt-1 max-h-32 space-y-1 overflow-auto text-muted-foreground">
        {problems.map((problem) => (
          <li key={`${problem.line}:${problem.message}`} className="whitespace-pre-wrap">
            {problem.line === undefined ? null : (
              <span className="font-mono text-foreground">
                <T>
                  Line <Var>{problem.line}</Var>:
                </T>{" "}
              </span>
            )}
            {problem.message}
          </li>
        ))}
      </ul>
    </div>
  );
}

import { assert, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";

import { projectOfWorkflowFolder } from "./WorkflowAgentThreads.ts";

const shells = [
  { id: ProjectId.make("one"), workspaceRoot: "/work/docx-online" },
  { id: ProjectId.make("two"), workspaceRoot: "/work/t3code" },
  { id: ProjectId.make("three"), workspaceRoot: "/elsewhere/T3Code/" },
];

it("a workflow in a project's folder starts its agents in that project", () => {
  assert.deepStrictEqual(projectOfWorkflowFolder("docx-online/mr-watch", shells), {
    id: ProjectId.make("one"),
  });
});

it("says why a workflow's folder names no single project", () => {
  assert.include(
    (projectOfWorkflowFolder("other/flow", shells) as { reason: string }).reason,
    "No project has a folder named other",
  );
  assert.include(
    (projectOfWorkflowFolder("t3code/flow", shells) as { reason: string }).reason,
    "2 projects have a folder named t3code",
  );
  assert.include(
    (projectOfWorkflowFolder("release", shells) as { reason: string }).reason,
    "needs a `project`",
  );
});

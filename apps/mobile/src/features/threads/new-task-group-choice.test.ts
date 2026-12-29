import { EnvironmentId, ProjectId, TaskGroupId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  NO_TASK_GROUP,
  readNewTaskGroupChoice,
  resolveNewTaskGroupChoice,
  setNewTaskGroupChoice,
  withCreationTaskGroup,
} from "./new-task-group-choice";

const environmentId = EnvironmentId.make("environment-1");
const otherEnvironmentId = EnvironmentId.make("environment-2");
const taskGroupId = TaskGroupId.make("group-a");
const open = { id: taskGroupId, environmentId, archivedAt: null };

describe("resolveNewTaskGroupChoice", () => {
  it("keeps none and new as chosen", () => {
    expect(resolveNewTaskGroupChoice(NO_TASK_GROUP, environmentId, [])).toBe(NO_TASK_GROUP);
    const fresh = { kind: "new" } as const;
    expect(resolveNewTaskGroupChoice(fresh, environmentId, [])).toBe(fresh);
  });

  it("keeps an open group on the draft's environment", () => {
    const choice = { kind: "existing", taskGroupId } as const;
    expect(resolveNewTaskGroupChoice(choice, environmentId, [open])).toBe(choice);
  });

  it("drops a group that was completed, deleted, or lives on another environment", () => {
    const choice = { kind: "existing", taskGroupId } as const;
    expect(resolveNewTaskGroupChoice(choice, environmentId, [])).toBe(NO_TASK_GROUP);
    expect(
      resolveNewTaskGroupChoice(choice, environmentId, [
        { ...open, archivedAt: "2026-06-01T00:00:00.000Z" },
      ]),
    ).toBe(NO_TASK_GROUP);
    expect(resolveNewTaskGroupChoice(choice, otherEnvironmentId, [open])).toBe(NO_TASK_GROUP);
  });
});

describe("withCreationTaskGroup", () => {
  it("puts the group on a thread creation and leaves other messages alone", () => {
    const creation = {
      projectId: ProjectId.make("project-1"),
      taskGroupId: null,
      workspaceMode: "local" as const,
    };
    expect(withCreationTaskGroup({ creation }, taskGroupId)).toEqual({
      creation: { ...creation, taskGroupId },
    });
    const plain = { creation: undefined };
    expect(withCreationTaskGroup(plain, taskGroupId)).toBe(plain);
  });
});

describe("new task group choices", () => {
  it("remembers a choice per draft and forgets it on none", () => {
    setNewTaskGroupChoice("draft-1", { kind: "new" });
    expect(readNewTaskGroupChoice("draft-1")).toEqual({ kind: "new" });
    expect(readNewTaskGroupChoice("draft-2")).toBe(NO_TASK_GROUP);
    setNewTaskGroupChoice("draft-1", NO_TASK_GROUP);
    expect(readNewTaskGroupChoice("draft-1")).toBe(NO_TASK_GROUP);
  });
});

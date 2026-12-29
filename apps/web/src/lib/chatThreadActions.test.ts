import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, TaskGroupId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  draftModelSelectionApplies,
  hasExplicitComposerModelSelection,
  startNewThreadFromContext,
} from "./chatThreadActions";

const CODEX_INSTANCE = ProviderInstanceId.make("codex");
const CODEX_SELECTION: ModelSelection = {
  instanceId: CODEX_INSTANCE,
  model: "gpt-5.4",
};

describe("chatThreadActions", () => {
  it("recognizes explicit composer model picks only when the active provider has a selection", () => {
    expect(
      hasExplicitComposerModelSelection({
        activeProvider: CODEX_INSTANCE,
        modelSelectionByProvider: { [CODEX_INSTANCE]: CODEX_SELECTION },
        modelSelectionExplicit: true,
      }),
    ).toBe(true);
    expect(
      hasExplicitComposerModelSelection({
        activeProvider: CODEX_INSTANCE,
        modelSelectionByProvider: { [CODEX_INSTANCE]: CODEX_SELECTION },
      }),
    ).toBe(false);
  });

  it("ignores seeded draft selections once a thread has started", () => {
    expect(draftModelSelectionApplies({}, false)).toBe(true);
    expect(draftModelSelectionApplies({}, true)).toBe(false);
    expect(draftModelSelectionApplies({ modelSelectionExplicit: true }, true)).toBe(true);
  });

  describe("startNewThreadFromContext", () => {
    const environmentId = EnvironmentId.make("env-1");
    const projectId = ProjectId.make("project-1");
    const groupId = TaskGroupId.make("group-1");
    const openGroup = { environmentId, id: groupId, archivedAt: null };
    const start = async (input: {
      activeThread?: { taskGroupId: TaskGroupId | null };
      activeDraftThread?: { taskGroupId: TaskGroupId | null };
      taskGroups: ReadonlyArray<{
        environmentId: EnvironmentId;
        id: TaskGroupId;
        archivedAt: string | null;
      }>;
    }) => {
      const handleNewThread = vi.fn(async () => null);
      await startNewThreadFromContext({
        activeThread: input.activeThread && { environmentId, projectId, ...input.activeThread },
        activeDraftThread: input.activeDraftThread
          ? { environmentId, projectId, ...input.activeDraftThread }
          : null,
        defaultProjectRef: null,
        handleNewThread,
        taskGroups: input.taskGroups,
      });
      return handleNewThread.mock.calls[0];
    };

    it("keeps a new thread in the viewed thread's open task group", async () => {
      expect(
        await start({ activeThread: { taskGroupId: groupId }, taskGroups: [openGroup] }),
      ).toEqual([scopeProjectRef(environmentId, projectId), { taskGroupId: groupId }]);
      expect(
        await start({ activeDraftThread: { taskGroupId: groupId }, taskGroups: [openGroup] }),
      ).toEqual([scopeProjectRef(environmentId, projectId), { taskGroupId: groupId }]);
    });

    it("starts ungrouped from an archived, unknown, or left group", async () => {
      const archived = { ...openGroup, archivedAt: "2026-12-01T00:00:00.000Z" };
      for (const input of [
        { activeThread: { taskGroupId: groupId }, taskGroups: [archived] },
        { activeThread: { taskGroupId: groupId }, taskGroups: [] },
        // The sent thread left the group its draft was made in.
        {
          activeThread: { taskGroupId: null },
          activeDraftThread: { taskGroupId: groupId },
          taskGroups: [openGroup],
        },
      ]) {
        expect(await start(input)).toStrictEqual([scopeProjectRef(environmentId, projectId)]);
      }
    });
  });
});

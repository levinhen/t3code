import type { EnvironmentTaskGroupShell } from "@t3tools/client-runtime/state/task-groups";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, TaskGroupId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadShellFixture } from "../../test-fixtures";
import {
  insertThreadListTaskGroupItems,
  layoutThreadListTaskGroups,
  type ThreadListTaskGroupUi,
} from "./threadListTaskGroups";
import { buildThreadListV2ListItems, type ThreadListV2ListItem } from "./threadListV2";

const environmentId = EnvironmentId.make("environment-1");
const projectId = ProjectId.make("project-test");
const NOW = "2026-06-02T00:00:00.000Z";
const groupA = TaskGroupId.make("group-a");
const groupB = TaskGroupId.make("group-b");
const NO_UI: ThreadListTaskGroupUi = { collapsedKeys: new Set(), settledExpandedKeys: new Set() };

function makeThread(
  id: string,
  overrides: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell {
  return makeThreadShellFixture({
    environmentId,
    id: ThreadId.make(id),
    title: id,
    ...overrides,
  });
}

function makeGroup(
  id: TaskGroupId,
  overrides: Partial<EnvironmentTaskGroupShell> = {},
): EnvironmentTaskGroupShell {
  return {
    environmentId,
    id,
    title: `Group ${id}`,
    hasCustomTitle: true,
    color: "blue",
    pinnedAt: null,
    pinOrderKey: null,
    archivedAt: null,
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    ...overrides,
  };
}

const key = (id: TaskGroupId) => `${environmentId}:${id}`;
const threadKey = (id: string) => `${environmentId}:${id}`;

function layout(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  groups: ReadonlyArray<EnvironmentTaskGroupShell>,
  options: Partial<Parameters<typeof layoutThreadListTaskGroups>[0]> = {},
) {
  return layoutThreadListTaskGroups({
    threads,
    groups,
    environmentId: null,
    searchQuery: "",
    now: NOW,
    selectedThreadKey: null,
    ui: NO_UI,
    ...options,
  });
}

describe("layoutThreadListTaskGroups", () => {
  it("moves open members into their group, so each thread shows once", () => {
    const loose = makeThread("loose");
    const member = makeThread("member", { taskGroupId: groupA });
    const result = layout([loose, member], [makeGroup(groupA)]);

    expect(result.rest).toEqual([loose]);
    expect(result.blocks).toHaveLength(1);
    expect(result.blocks[0]!.header).toMatchObject({
      type: "v2-task-group",
      groupKey: key(groupA),
      collapsed: false,
      memberCount: 1,
      dot: null,
    });
    expect(result.blocks[0]!.members.map((item) => item.thread.id)).toEqual(["member"]);
  });

  it("keeps the thread array itself when there are no groups or a search runs", () => {
    const threads = [makeThread("member", { taskGroupId: groupA })];
    expect(layout(threads, []).rest).toBe(threads);
    const searching = layout(threads, [makeGroup(groupA)], { searchQuery: "mem" });
    expect(searching.rest).toBe(threads);
    expect(searching.blocks).toEqual([]);
  });

  it("leaves snoozed members in the ordinary list", () => {
    const snoozed = makeThread("snoozed", {
      taskGroupId: groupA,
      snoozedUntil: "2026-06-03T00:00:00.000Z",
    });
    const result = layout([snoozed], [makeGroup(groupA)]);
    expect(result.rest).toEqual([snoozed]);
    expect(result.blocks[0]!.members).toEqual([]);
  });

  it("folds settled members until the fold is opened", () => {
    const open = makeThread("open", { taskGroupId: groupA });
    const settled = makeThread("settled", { taskGroupId: groupA, settledOverride: "settled" });
    const folded = layout([open, settled], [makeGroup(groupA)]);
    expect(folded.rest).toEqual([]);
    expect(folded.blocks[0]!.settledFold).toMatchObject({ count: 1, expanded: false });
    expect(folded.blocks[0]!.settledMembers).toEqual([]);

    const expanded = layout([open, settled], [makeGroup(groupA)], {
      ui: { collapsedKeys: new Set(), settledExpandedKeys: new Set([key(groupA)]) },
    });
    expect(expanded.blocks[0]!.settledFold).toMatchObject({ count: 1, expanded: true });
    expect(expanded.blocks[0]!.settledMembers.map((item) => item.thread.id)).toEqual(["settled"]);
  });

  it("shows only the open thread of a closed group, and flags hidden members that need you", () => {
    const selected = makeThread("selected", { taskGroupId: groupA });
    const asking = makeThread("asking", { taskGroupId: groupA, hasPendingApprovals: true });
    const settled = makeThread("settled", { taskGroupId: groupA, settledOverride: "settled" });
    const result = layout([selected, asking, settled], [makeGroup(groupA)], {
      selectedThreadKey: threadKey("selected"),
      ui: { collapsedKeys: new Set([key(groupA)]), settledExpandedKeys: new Set() },
    });
    const block = result.blocks[0]!;
    expect(block.header).toMatchObject({ collapsed: true, memberCount: 3, dot: "attention" });
    expect(block.members.map((item) => item.thread.id)).toEqual(["selected"]);
    expect(block.settledFold).toBeNull();
    expect(result.rest).toEqual([]);
  });

  it("lists completed groups separately and leaves their threads loose", () => {
    const member = makeThread("member", { taskGroupId: groupB });
    const result = layout(
      [member],
      [makeGroup(groupA), makeGroup(groupB, { archivedAt: "2026-06-01T12:00:00.000Z" })],
    );
    expect(result.rest).toEqual([member]);
    expect(result.blocks.map((block) => block.header.group.id)).toEqual([groupA]);
    expect(result.completed.map((group) => group.id)).toEqual([groupB]);
  });

  it("hides empty groups while a project filter is on", () => {
    const groups = [makeGroup(groupA)];
    expect(layout([], groups).blocks).toHaveLength(1);
    expect(layout([], groups, { projectRefs: [{ environmentId, projectId }] }).blocks).toHaveLength(
      0,
    );
  });

  it("keeps another environment's groups out of an environment's list", () => {
    const other = makeGroup(groupA, { environmentId: EnvironmentId.make("environment-2") });
    const member = makeThread("member", { taskGroupId: groupA });
    const result = layout([member], [other], { environmentId });
    expect(result.rest).toEqual([member]);
    expect(result.blocks).toEqual([]);
  });
});

describe("insertThreadListTaskGroupItems", () => {
  it("places groups after the pinned rows and completed groups at the end", () => {
    const pinned = makeThread("pinned");
    const loose = makeThread("loose");
    const member = makeThread("member", { taskGroupId: groupA });
    const result = layout(
      [pinned, loose, member],
      [
        makeGroup(groupA, { color: "green" }),
        makeGroup(groupB, { archivedAt: "2026-06-01T12:00:00.000Z" }),
      ],
    );
    const items = buildThreadListV2ListItems({
      items: [
        {
          thread: pinned,
          variant: "card",
          snoozed: false,
          pinned: true,
          wokeAt: null,
          isLast: false,
        },
        {
          thread: loose,
          variant: "card",
          snoozed: false,
          pinned: false,
          wokeAt: null,
          isLast: true,
        },
      ],
      pendingTasks: [],
    });
    const placed = insertThreadListTaskGroupItems(items, result, {});
    const summary = placed.map((item: ThreadListV2ListItem) =>
      item.type === "v2-thread" ? `${item.type}:${item.item.thread.id}` : item.type,
    );
    expect(summary).toEqual([
      "v2-thread:pinned",
      "v2-task-group",
      "v2-thread:member",
      "v2-thread:loose",
      "v2-task-groups-completed",
    ]);
    const memberRow = placed[2]!;
    expect(memberRow.type === "v2-thread" ? memberRow.taskGroupRail : null).toBe("green");
  });

  it("returns the items themselves when there is nothing to place", () => {
    const items = buildThreadListV2ListItems({ items: [], pendingTasks: [] });
    expect(insertThreadListTaskGroupItems(items, { rest: [], blocks: [], completed: [] }, {})).toBe(
      items,
    );
  });
});

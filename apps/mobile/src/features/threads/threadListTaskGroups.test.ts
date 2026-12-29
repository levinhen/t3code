import type { EnvironmentTaskGroupShell } from "@t3tools/client-runtime/state/task-groups";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, TaskGroupId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadShellFixture } from "../../test-fixtures";
import {
  insertThreadListTaskGroupItems,
  layoutThreadListTaskGroups,
  type ThreadListTaskGroupUi,
} from "./threadListTaskGroups";
import { buildThreadListRowItems, type ThreadListRowItem } from "./threadList";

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
    snoozedShelfExpanded: false,
    ui: NO_UI,
    ...options,
  });
}

const SHELF = { snoozedShelfExpanded: true, shelfDisabled: false };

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

  it("leaves snoozed members in the ordinary list while the group has an open member", () => {
    const open = makeThread("open", { taskGroupId: groupA });
    const snoozed = makeThread("snoozed", {
      taskGroupId: groupA,
      snoozedUntil: "2026-06-03T00:00:00.000Z",
    });
    const result = layout([open, snoozed], [makeGroup(groupA)]);
    expect(result.rest).toEqual([snoozed]);
    expect(result.blocks[0]!.members.map((item) => item.thread.id)).toEqual(["open"]);
    expect(result.snoozedMemberCount).toBe(0);
  });

  it("moves a group snoozed whole to the Snoozed shelf, shown while the shelf is open", () => {
    const snoozed = makeThread("snoozed", {
      taskGroupId: groupA,
      snoozedUntil: "2026-06-03T00:00:00.000Z",
    });
    const closed = layout([snoozed], [makeGroup(groupA)]);
    expect(closed.rest).toEqual([]);
    expect(closed.blocks).toEqual([]);
    expect(closed.snoozedBlocks).toEqual([]);
    expect(closed.snoozedMemberCount).toBe(1);

    const open = layout([snoozed], [makeGroup(groupA)], { snoozedShelfExpanded: true });
    expect(open.snoozedBlocks[0]!.header).toMatchObject({ snoozed: true, collapsed: false });
    expect(open.snoozedBlocks[0]!.members.map((item) => [item.thread.id, item.snoozed])).toEqual([
      ["snoozed", true],
    ]);

    const selected = layout([snoozed], [makeGroup(groupA)], {
      selectedThreadKey: threadKey("snoozed"),
    });
    expect(selected.snoozedBlocks[0]!.header).toMatchObject({ collapsed: true });
    expect(selected.snoozedBlocks[0]!.members.map((item) => item.thread.id)).toEqual(["snoozed"]);
  });

  it("keeps a group in place when settling its last awake member leaves only snoozed ones", () => {
    const snoozed = makeThread("snoozed", {
      taskGroupId: groupA,
      snoozedUntil: "2026-06-03T00:00:00.000Z",
      snoozedAt: "2026-06-01T10:00:00.000Z",
    });
    const settled = makeThread("settled", {
      taskGroupId: groupA,
      settledOverride: "settled",
      settledAt: "2026-06-01T11:00:00.000Z",
    });
    const result = layout([snoozed, settled], [makeGroup(groupA)]);
    expect(result.rest).toEqual([snoozed]);
    expect(result.snoozedMemberCount).toBe(0);
    expect(result.blocks[0]!.header).toMatchObject({ snoozed: false });
    expect(result.blocks[0]!.settledFold).toMatchObject({ count: 1 });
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
    const items = buildThreadListRowItems({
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
    const placed = insertThreadListTaskGroupItems(items, result, {}, SHELF);
    const summary = placed.map((item: ThreadListRowItem) =>
      item.type === "list-thread" ? `${item.type}:${item.item.thread.id}` : item.type,
    );
    expect(summary).toEqual([
      "list-thread:pinned",
      "v2-task-group",
      "list-thread:member",
      "list-thread:loose",
      "v2-task-groups-completed",
    ]);
    const memberRow = placed[2]!;
    expect(memberRow.type === "list-thread" ? memberRow.taskGroupRail : null).toBe("green");
  });

  it("shortens rows to one line only when every member is in one project", () => {
    const other = ProjectId.make("project-other");
    const oneLine = (settledProject: ProjectId) => {
      const result = layout(
        [
          makeThread("open", { taskGroupId: groupA, projectId }),
          makeThread("settled", {
            taskGroupId: groupA,
            projectId: settledProject,
            settledOverride: "settled",
          }),
        ],
        [makeGroup(groupA)],
      );
      return insertThreadListTaskGroupItems([], result, {}, SHELF).flatMap((item) =>
        item.type === "list-thread" ? [item.taskGroupOneLine] : [],
      );
    };
    expect(oneLine(projectId)).toEqual([true]);
    expect(oneLine(other)).toEqual([false]);
  });

  it("returns the items themselves when there is nothing to place", () => {
    const items = buildThreadListRowItems({ items: [], pendingTasks: [] });
    expect(
      insertThreadListTaskGroupItems(
        items,
        { rest: [], blocks: [], snoozedBlocks: [], snoozedMemberCount: 0, completed: [] },
        {},
        SHELF,
      ),
    ).toBe(items);
  });

  it("opens a Snoozed shelf for a group snoozed whole, counting its members", () => {
    const loose = makeThread("loose");
    const snoozed = makeThread("snoozed", {
      taskGroupId: groupA,
      snoozedUntil: "2026-06-03T00:00:00.000Z",
    });
    const result = layout([loose, snoozed], [makeGroup(groupA)], { snoozedShelfExpanded: true });
    const items = buildThreadListRowItems({
      items: [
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
    const placed = insertThreadListTaskGroupItems(items, result, {}, SHELF);
    expect(
      placed.map((item: ThreadListRowItem) =>
        item.type === "list-thread"
          ? `${item.type}:${item.item.thread.id}`
          : item.type === "list-snoozed-shelf"
            ? `${item.type}:${item.count}`
            : item.type,
      ),
    ).toEqual([
      "list-thread:loose",
      "list-snoozed-shelf:1",
      "v2-task-group",
      "list-thread:snoozed",
    ]);
  });
});

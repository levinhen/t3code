import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  sidebarChildrenWithListedParents,
  type IdleSubagentChildren,
} from "@t3tools/client-runtime/state/threads";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture, type ThreadFixtureOverrides } from "../../test-fixtures";
import { DEFAULT_SIDEBAR_ROW_LAYOUT, resolveSidebarRowLayout } from "./sidebarRowLayout";
import {
  buildSidebarThreadTree,
  collectVisibleSidebarDescendants,
  canNestSidebarThread,
  sidebarMemberInstanceIds,
  sidebarModelStack,
  sidebarRowSpineInsetRem,
  summarizeSidebarSubtree,
} from "./subagentTree";

const localEnv = EnvironmentId.make("local");
const remoteEnv = EnvironmentId.make("remote");
const projectId = ProjectId.make("project-1");
const NONE: ReadonlySet<string> = new Set();
const NO_IDLE: ReadonlyMap<string, IdleSubagentChildren> = new Map();
const codex = ProviderInstanceId.make("codex");
const claude = ProviderInstanceId.make("claudeAgent");
const running = (providerInstanceId: ProviderInstanceId) => ({
  status: "running" as const,
  activeRunId: null,
  providerInstanceId,
  providerName: providerInstanceId,
  lastError: null,
  updatedAt: "2026-03-09T10:00:00.000Z",
});

function makeThread(overrides: ThreadFixtureOverrides = {}) {
  return makeThreadFixture({
    environmentId: localEnv,
    projectId,
    ...overrides,
  });
}

const buildSidebarChildThreadsByParent = (...args: Parameters<typeof buildSidebarThreadTree>) =>
  buildSidebarThreadTree(...args).childThreadsByParent;

describe("sidebar subagent tree", () => {
  it("groups multi-level subagents, side chats, and remote delegated tasks under their parent", () => {
    const rootId = ThreadId.make("root");
    const childAId = ThreadId.make("child-a");
    const childBId = ThreadId.make("child-b");
    const grandchildId = ThreadId.make("grandchild");
    const remoteChildId = ThreadId.make("remote-child");
    const archivedChildId = ThreadId.make("archived-child");

    const root = makeThread({ id: rootId, createdAt: "2026-03-09T10:00:00.000Z" });
    const childB = makeThread({
      id: childBId,
      createdAt: "2026-03-09T10:02:00.000Z",
      lineage: {
        rootThreadId: rootId,
        parentThreadId: rootId,
        relationshipToParent: "subagent",
      },
    });
    const childA = makeThread({
      id: childAId,
      createdAt: "2026-03-09T10:01:00.000Z",
      lineage: {
        rootThreadId: rootId,
        parentThreadId: rootId,
        relationshipToParent: "fork",
        sideChat: true,
      },
    });
    const grandchild = makeThread({
      id: grandchildId,
      createdAt: "2026-03-09T10:03:00.000Z",
      lineage: {
        rootThreadId: rootId,
        parentThreadId: childAId,
        relationshipToParent: "subagent",
      },
    });
    const remoteChild = makeThread({
      environmentId: remoteEnv,
      id: remoteChildId,
      createdAt: "2026-03-09T10:04:00.000Z",
      delegatedFrom: {
        environmentId: localEnv,
        threadId: rootId,
        title: "Root",
      },
    });
    const archivedChild = makeThread({
      id: archivedChildId,
      createdAt: "2026-03-09T10:05:00.000Z",
      archivedAt: "2026-03-09T10:06:00.000Z",
      lineage: {
        rootThreadId: rootId,
        parentThreadId: rootId,
        relationshipToParent: "subagent",
      },
    });

    const remoteChildKey = scopedThreadKey(scopeThreadRef(remoteEnv, remoteChildId));
    const rootKey = scopedThreadKey(scopeThreadRef(localEnv, rootId));
    const childAKey = scopedThreadKey(scopeThreadRef(localEnv, childAId));

    const byParent = buildSidebarChildThreadsByParent(
      [root, childB, childA, grandchild, remoteChild, archivedChild],
      new Set([remoteChildKey]),
    );

    expect(byParent.get(rootKey)?.map((thread) => thread.id)).toEqual([
      childAId,
      childBId,
      remoteChildId,
    ]);
    expect(byParent.get(childAKey)?.map((thread) => thread.id)).toEqual([grandchildId]);
    expect(summarizeSidebarSubtree(rootKey, byParent)).toEqual({
      totalCount: 4,
      runningCount: 0,
      attentionCount: 0,
      failedCount: 0,
      doneCount: 4,
    });
  });

  it("moves display subtrees independently of lineage and rejects a descendant as a parent", () => {
    const root = makeThread({ id: ThreadId.make("root") });
    const target = makeThread({ id: ThreadId.make("target") });
    const child = makeThread({
      id: ThreadId.make("child"),
      sidebarParent: { kind: "thread", threadId: target.id },
      lineage: { parentThreadId: root.id, rootThreadId: root.id, relationshipToParent: "subagent" },
    });
    const grandchild = makeThread({
      id: ThreadId.make("grandchild"),
      lineage: {
        parentThreadId: child.id,
        rootThreadId: root.id,
        relationshipToParent: "subagent",
      },
    });
    const promoted = makeThread({
      id: ThreadId.make("promoted"),
      sidebarParent: { kind: "top_level" },
      lineage: { parentThreadId: root.id, rootThreadId: root.id, relationshipToParent: "subagent" },
    });
    const rows = [root, target, child, grandchild, promoted];
    const grouped = buildSidebarChildThreadsByParent(rows, sidebarChildrenWithListedParents(rows));
    const key = (thread: typeof root) =>
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    expect(grouped.get(key(root))).toBeUndefined();
    expect(grouped.get(key(target))).toEqual([child]);
    expect(grouped.get(key(child))).toEqual([grandchild]);
    expect(canNestSidebarThread(target, grandchild, grouped)).toBe(false);
    expect(canNestSidebarThread(child, root, grouped)).toBe(true);
  });

  it("defaults collapsed, expands on explicit toggle or an open descendant, and peeks running ones", () => {
    const rootId = ThreadId.make("root");
    const childId = ThreadId.make("child");
    const grandchildId = ThreadId.make("grandchild");
    const rootKey = scopedThreadKey(scopeThreadRef(localEnv, rootId));
    const childKey = scopedThreadKey(scopeThreadRef(localEnv, childId));
    const grandchildKey = scopedThreadKey(scopeThreadRef(localEnv, grandchildId));

    const idleThreads = [
      makeThread({ id: rootId }),
      makeThread({
        id: childId,
        lineage: { rootThreadId: rootId, parentThreadId: rootId, relationshipToParent: "subagent" },
      }),
      makeThread({
        id: grandchildId,
        lineage: {
          rootThreadId: rootId,
          parentThreadId: childId,
          relationshipToParent: "subagent",
        },
      }),
    ];
    const idleByParent = buildSidebarChildThreadsByParent(idleThreads, new Set());

    expect(collectVisibleSidebarDescendants(rootKey, idleByParent, NO_IDLE, {}, null).rows).toEqual(
      [],
    );

    const manualExpanded = collectVisibleSidebarDescendants(
      rootKey,
      idleByParent,
      NO_IDLE,
      { [rootKey]: true },
      null,
    );
    expect(manualExpanded.fold.isExpanded).toBe(true);
    expect(manualExpanded.rows.map((row) => [row.thread.id, row.depth])).toEqual([[childId, 1]]);

    const activeGrandchild = collectVisibleSidebarDescendants(
      rootKey,
      idleByParent,
      NO_IDLE,
      {},
      grandchildKey,
    );
    expect(activeGrandchild.rows.map((row) => [row.thread.id, row.depth])).toEqual([
      [childId, 1],
      [grandchildId, 2],
    ]);

    const explicitlyCollapsed = collectVisibleSidebarDescendants(
      rootKey,
      idleByParent,
      NO_IDLE,
      { [rootKey]: false },
      grandchildKey,
    );
    expect(explicitlyCollapsed.fold.isExpanded).toBe(false);
    // The open thread still shows, one level under the collapsed parent.
    expect(explicitlyCollapsed.rows.map((row) => [row.thread.id, row.depth, row.peek])).toEqual([
      [grandchildId, 1, true],
    ]);

    const runningThreads = [
      makeThread({ id: rootId }),
      makeThread({
        id: childId,
        lineage: { rootThreadId: rootId, parentThreadId: rootId, relationshipToParent: "subagent" },
        runtime: running(codex),
      }),
    ];
    const runningByParent = buildSidebarChildThreadsByParent(runningThreads, new Set());
    const peekRunning = collectVisibleSidebarDescendants(
      rootKey,
      runningByParent,
      NO_IDLE,
      {},
      null,
    );
    expect(peekRunning.fold.isExpanded).toBe(false);
    expect(peekRunning.fold.summary).toEqual({
      totalCount: 1,
      runningCount: 1,
      attentionCount: 0,
      failedCount: 0,
      doneCount: 0,
    });
    expect(peekRunning.rows.map((row) => [row.threadKey, row.peek])).toEqual([[childKey, true]]);
    // Its only child shows either way, so there is nothing to fold.
    expect(peekRunning.fold.foldableCount).toBe(0);
  });

  it("counts the idle children the shell left out before and after their rows load", () => {
    const rootId = ThreadId.make("root");
    const childId = ThreadId.make("child");
    const otherId = ThreadId.make("other");
    const rootKey = scopedThreadKey(scopeThreadRef(localEnv, rootId));
    const childKey = scopedThreadKey(scopeThreadRef(localEnv, childId));
    const otherKey = scopedThreadKey(scopeThreadRef(localEnv, otherId));
    const idle = new Map<string, IdleSubagentChildren>([
      [
        rootKey,
        {
          threadKeys: [childKey, otherKey],
          failedThreadKeys: new Set([otherKey]),
          providerInstanceIds: [claude],
        },
      ],
    ]);
    const shellOnly = buildSidebarChildThreadsByParent([makeThread({ id: rootId })], NONE);

    const collapsed = collectVisibleSidebarDescendants(rootKey, shellOnly, idle, {}, null);
    expect(collapsed).toMatchObject({
      fold: { isExpanded: false, foldableCount: 2 },
      rows: [],
      familyKeys: [],
    });
    expect(collapsed.fold.summary).toMatchObject({
      totalCount: 2,
      failedCount: 1,
      doneCount: 1,
    });

    const loading = collectVisibleSidebarDescendants(
      rootKey,
      shellOnly,
      idle,
      { [rootKey]: true },
      null,
    );
    expect(loading).toMatchObject({
      fold: { isExpanded: true, foldableCount: 2 },
      rows: [],
      familyKeys: [rootKey],
    });

    const subagent = (id: ThreadId) =>
      makeThread({
        id,
        providerInstanceId: claude,
        lineage: { rootThreadId: rootId, parentThreadId: rootId, relationshipToParent: "subagent" },
      });
    const oneLoaded = buildSidebarChildThreadsByParent(
      [makeThread({ id: rootId }), subagent(childId)],
      NONE,
    );
    const partly = collectVisibleSidebarDescendants(
      rootKey,
      oneLoaded,
      idle,
      { [rootKey]: true },
      null,
    );
    // A loaded child is not counted again, and the parent keeps its family mounted.
    expect(partly.fold.summary).toMatchObject({ totalCount: 2, failedCount: 1, doneCount: 1 });
    expect(partly.rows.map((row) => row.threadKey)).toEqual([childKey]);
    expect(partly.familyKeys).toEqual([rootKey]);
  });

  it("stacks the models the user brought in, loaded or not, but no agent's subagents", () => {
    const cursor = ProviderInstanceId.make("cursor");
    const antigravity = ProviderInstanceId.make("antigravity");
    const root = makeThread({ id: ThreadId.make("root"), providerInstanceId: codex });
    const rootKey = scopedThreadKey(scopeThreadRef(localEnv, root.id));
    const child = (id: string, instanceId: ProviderInstanceId, createdBy: "user" | "agent") => {
      const thread = makeThread({
        id: ThreadId.make(id),
        providerInstanceId: instanceId,
        lineage: {
          rootThreadId: root.id,
          parentThreadId: root.id,
          relationshipToParent: "subagent",
        },
      });
      return { ...thread, source: { ...thread.source, createdBy } };
    };
    const rows = [root, child("asked", claude, "user"), child("dispatched", cursor, "agent")];
    const { childThreadsByParent: children, memberThreadsByParent: memberChildren } =
      buildSidebarThreadTree(rows, NONE);
    expect(children.get(rootKey)?.map((thread) => thread.id)).toEqual([
      ThreadId.make("dispatched"),
    ]);
    expect(sidebarMemberInstanceIds(rootKey, memberChildren, NO_IDLE)).toEqual([claude]);
    const idle = new Map([
      [
        rootKey,
        {
          threadKeys: [],
          failedThreadKeys: NONE,
          providerInstanceIds: [antigravity, cursor],
          memberInstanceIds: [antigravity],
        },
      ],
    ]);
    const members = sidebarMemberInstanceIds(rootKey, memberChildren, idle);
    expect(members).toEqual([antigravity, claude]);

    // Its own model comes first, and what no longer fits is dropped from the end.
    const known = new Map([codex, claude, cursor, antigravity].map((id) => [id as string, id]));
    const switched = { ...root, providerInstanceHistory: [cursor, codex] };
    expect(sidebarModelStack(switched, known)).toEqual([codex, cursor]);
    expect(sidebarModelStack(switched, known, members)).toEqual([codex, antigravity, claude]);
    known.delete(antigravity);
    expect(sidebarModelStack(switched, known, members)).toEqual([codex, claude, cursor]);
  });

  it("counts each state apart and peeks the running and waiting ones in tree order", () => {
    const rootId = ThreadId.make("root");
    const rootKey = scopedThreadKey(scopeThreadRef(localEnv, rootId));
    const id = (name: string) => ThreadId.make(name);
    const under = (parent: ThreadId) => ({
      rootThreadId: rootId,
      parentThreadId: parent,
      relationshipToParent: "subagent" as const,
    });
    const threads = [
      makeThread({ id: rootId, createdAt: "2026-03-09T10:00:00.000Z" }),
      makeThread({
        id: id("done"),
        lineage: under(rootId),
      }),
      makeThread({
        id: id("needs-approval"),
        hasPendingApprovals: true,
        lineage: under(id("done")),
      }),
      makeThread({
        id: id("failed"),
        runtime: { ...running(codex), status: "failed" },
        lineage: under(rootId),
      }),
      makeThread({
        id: id("running"),
        runtime: running(codex),
        lineage: under(rootId),
      }),
    ];
    const byParent = buildSidebarChildThreadsByParent(threads, NONE);

    const collapsed = collectVisibleSidebarDescendants(rootKey, byParent, NO_IDLE, {}, null);
    expect(collapsed.fold.summary).toMatchObject({
      totalCount: 4,
      attentionCount: 1,
      runningCount: 1,
      failedCount: 1,
      doneCount: 1,
    });
    expect(collapsed.rows.map((row) => [row.thread.id, row.depth, row.peek])).toEqual([
      [id("needs-approval"), 1, true],
      [id("running"), 1, true],
    ]);
    expect(collapsed.fold.foldableCount).toBe(2);

    // Expanded, a collapsed child peeks its own waiting descendant one level under it.
    const expanded = collectVisibleSidebarDescendants(
      rootKey,
      byParent,
      NO_IDLE,
      { [rootKey]: true },
      null,
    );
    expect(expanded.rows.map((row) => [row.thread.id, row.depth, row.peek])).toEqual([
      [id("done"), 1, false],
      [id("needs-approval"), 2, true],
      [id("failed"), 1, false],
      [id("running"), 1, false],
    ]);
    expect(expanded.fold.foldableCount).toBe(2);
    // The peeked row's only sibling line ends at it, while its parent's runs on to "failed".
    expect(expanded.rows.map((row) => row.openLines)).toEqual([0b1, 0b01, 0b1, 0b0]);
    expect(expanded.rows.map((row) => row.startsLine)).toEqual([true, true, false, false]);
  });

  it("handles parent cycles safely without looping", () => {
    const aId = ThreadId.make("a");
    const bId = ThreadId.make("b");
    const aKey = scopedThreadKey(scopeThreadRef(localEnv, aId));
    const threads = [
      makeThread({
        id: aId,
        lineage: { rootThreadId: aId, parentThreadId: bId, relationshipToParent: "subagent" },
      }),
      makeThread({
        id: bId,
        lineage: { rootThreadId: aId, parentThreadId: aId, relationshipToParent: "subagent" },
      }),
    ];
    const byParent = buildSidebarChildThreadsByParent(threads, new Set());
    const result = collectVisibleSidebarDescendants(
      aKey,
      byParent,
      NO_IDLE,
      { [aKey]: true },
      null,
    );
    expect(result.fold.summary.totalCount).toBe(1);
    expect(result.rows.map((row) => row.thread.id)).toEqual([bId]);
  });

  it("rejects nesting a child onto its current direct parent", () => {
    const parentId = ThreadId.make("parent");
    const childId = ThreadId.make("child");
    const otherId = ThreadId.make("other");
    const parent = makeThread({ id: parentId });
    const child = makeThread({
      id: childId,
      lineage: {
        rootThreadId: parentId,
        parentThreadId: parentId,
        relationshipToParent: "subagent",
      },
    });
    const other = makeThread({ id: otherId });
    const byParent = buildSidebarChildThreadsByParent([parent, child, other], NONE);
    expect(canNestSidebarThread(child, parent, byParent)).toBe(false);
    expect(canNestSidebarThread(child, other, byParent)).toBe(true);
    expect(canNestSidebarThread(parent, child, byParent)).toBe(false);
  });

  it("anchors the nested spine to the center of the parent's leading icon across row variants", () => {
    const noAgents = resolveSidebarRowLayout({
      top: ["projectIcon", "projectName", "spacer", "time"],
      middle: ["title"],
      hidden: ["agents"],
    });
    const noIcons = resolveSidebarRowLayout({
      top: ["projectName", "spacer", "time"],
      middle: ["title"],
      hidden: ["projectIcon", "agents"],
    });
    const oneLineCard = resolveSidebarRowLayout({
      top: ["projectIcon", "projectName", "title", "spacer", "time"],
      middle: [],
      bottom: [],
    });

    expect(
      sidebarRowSpineInsetRem({
        variant: "card",
        inTaskGroup: false,
        layout: DEFAULT_SIDEBAR_ROW_LAYOUT,
      }),
    ).toBe(1.375);
    expect(
      sidebarRowSpineInsetRem({
        variant: "card",
        inTaskGroup: false,
        layout: oneLineCard,
      }),
    ).toBe(1.125);
    expect(
      sidebarRowSpineInsetRem({
        variant: "card",
        inTaskGroup: false,
        layout: noAgents,
      }),
    ).toBe(1.1875);

    expect(
      sidebarRowSpineInsetRem({
        variant: "folder-multiline",
        inTaskGroup: true,
        layout: DEFAULT_SIDEBAR_ROW_LAYOUT,
      }),
    ).toBe(1.375);
    expect(
      sidebarRowSpineInsetRem({
        variant: "folder-multiline",
        inTaskGroup: true,
        layout: noAgents,
      }),
    ).toBe(1.1875);
    expect(
      sidebarRowSpineInsetRem({
        variant: "folder",
        inTaskGroup: false,
        layout: DEFAULT_SIDEBAR_ROW_LAYOUT,
      }),
    ).toBe(2);
    expect(
      sidebarRowSpineInsetRem({
        variant: "folder",
        inTaskGroup: false,
        layout: noAgents,
      }),
    ).toBe(2.8125);

    expect(
      sidebarRowSpineInsetRem({
        variant: "slim",
        inTaskGroup: false,
        layout: DEFAULT_SIDEBAR_ROW_LAYOUT,
      }),
    ).toBe(1.125);
    expect(
      sidebarRowSpineInsetRem({
        variant: "slim",
        inTaskGroup: false,
        layout: resolveSidebarRowLayout({ hidden: ["projectIcon"] }),
      }),
    ).toBe(1.375);
    expect(
      sidebarRowSpineInsetRem({
        variant: "slim",
        inTaskGroup: false,
        layout: noIcons,
      }),
    ).toBe(1.1875);

    expect(
      sidebarRowSpineInsetRem({
        variant: "outline",
        inTaskGroup: false,
        layout: DEFAULT_SIDEBAR_ROW_LAYOUT,
      }),
    ).toBe(2.5);
    expect(
      sidebarRowSpineInsetRem({
        variant: "outline",
        inTaskGroup: false,
        layout: noIcons,
      }),
    ).toBe(2.5625);
  });

  it("hides user-directed members from sidebar descendant rows while re-parenting their agent subagents to root", () => {
    const rootId = ThreadId.make("root");
    const memberId = ThreadId.make("member");
    const helperId = ThreadId.make("member-helper");
    const rootKey = scopedThreadKey(scopeThreadRef(localEnv, rootId));
    const root = makeThread({ id: rootId });
    const rawMember = makeThread({
      id: memberId,
      providerInstanceId: claude,
      runtime: running(claude),
      hasPendingApprovals: true,
      lineage: { rootThreadId: rootId, parentThreadId: rootId, relationshipToParent: "subagent" },
    });
    const member = { ...rawMember, source: { ...rawMember.source, createdBy: "user" as const } };
    const helper = makeThread({
      id: helperId,
      runtime: running(codex),
      lineage: { rootThreadId: rootId, parentThreadId: memberId, relationshipToParent: "subagent" },
    });

    const memberOnly = buildSidebarChildThreadsByParent([root, member], NONE);
    const emptyTree = collectVisibleSidebarDescendants(rootKey, memberOnly, NO_IDLE, {}, null);
    expect(emptyTree.rows).toEqual([]);
    expect(emptyTree.fold.summary.totalCount).toBe(0);
    expect(emptyTree.familyKeys).toEqual([]);

    const withHelper = buildSidebarChildThreadsByParent([root, member, helper], NONE);
    const helperTree = collectVisibleSidebarDescendants(rootKey, withHelper, NO_IDLE, {}, null);
    expect(helperTree.rows.map((row) => [row.thread.id, row.depth, row.peek])).toEqual([
      [helperId, 1, true],
    ]);
    expect(helperTree.fold.summary.totalCount).toBe(1);
  });
});

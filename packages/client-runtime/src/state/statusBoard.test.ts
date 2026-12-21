import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type NextStepOffer,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  scopedProjectKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "../environment/scoped.ts";
import { threadKey } from "./entities.ts";
import { presentThreadShell, type EnvironmentThreadShell } from "./models.ts";
import { v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import {
  buildStatusBoard,
  nextNeedsYou,
  nextNeedsYouOrder,
  nextStepOffersByThread,
  resolveStatusColumn,
  statusBoardForProject,
  statusNeedsYouCount,
  type StatusBoard,
} from "./statusBoard.ts";
import type { IdleSubagentChildren } from "./threadShell.ts";

const env = EnvironmentId.make("local");
const codex = ProviderInstanceId.make("codex");
const NOW = "2026-03-09T12:00:00.000Z";
const NONE: ReadonlySet<string> = new Set();
const NO_IDLE: ReadonlyMap<string, IdleSubagentChildren> = new Map();
const NO_OFFERS: ReadonlyMap<string, NextStepOffer> = new Map();

const runtime = (status: "running" | "idle" | "failed") => ({
  status,
  activeRunId: null,
  providerInstanceId: codex,
  providerName: "codex",
  lastError: null,
  updatedAt: "2026-03-09T10:00:00.000Z",
});
const run = (status: "completed" | "failed", completedAt: string) => ({
  runId: RunId.make(`run-${completedAt}`),
  status,
  requestedAt: completedAt,
  startedAt: completedAt,
  completedAt,
  assistantMessageId: null,
});

const base = presentThreadShell(env, v2ThreadShell);

function thread(
  id: string,
  overrides: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell {
  const threadId = ThreadId.make(id);
  return {
    ...base,
    id: threadId,
    lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
    ...overrides,
  };
}
function sub(id: string, parent: string, overrides: Partial<EnvironmentThreadShell> = {}) {
  return thread(id, {
    lineage: {
      rootThreadId: ThreadId.make(parent),
      parentThreadId: ThreadId.make(parent),
      relationshipToParent: "subagent",
    },
    ...overrides,
  });
}
const key = (id: string) => scopedThreadKey(scopeThreadRef(env, ThreadId.make(id)));

function board(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  options: {
    idleSubagents?: ReadonlyMap<string, IdleSubagentChildren>;
    hiddenThreadKeys?: ReadonlySet<string>;
    nextSteps?: ReadonlyMap<string, NextStepOffer>;
  } = {},
) {
  return buildStatusBoard({
    threads,
    delegatedUnderParent: NONE,
    idleSubagents: options.idleSubagents ?? NO_IDLE,
    hiddenThreadKeys: options.hiddenThreadKeys ?? NONE,
    nextSteps: options.nextSteps ?? NO_OFFERS,
    now: NOW,
  });
}
/** Each column as card keys: a sub group's members in brackets, a thread's folded subs in braces. */
function shape(result: StatusBoard) {
  const describeCards = (column: keyof StatusBoard) =>
    result[column].map((card) =>
      card.kind === "thread"
        ? card.subs.length + card.unloadedSubCount === 0
          ? card.thread.id
          : `${card.thread.id} {${card.subs.map((each) => each.id).join(",")}${
              card.unloadedSubCount > 0 ? ` +${card.unloadedSubCount}` : ""
            }}`
        : `${card.key} [${card.threads.map((each) => each.id).join(",")}${
            card.unloadedCount > 0 ? ` +${card.unloadedCount}` : ""
          }]`,
    );
  return {
    attention: describeCards("attention"),
    working: describeCards("working"),
    done: describeCards("done"),
    continue: describeCards("continue"),
    idle: describeCards("idle"),
  };
}

describe("resolveStatusColumn", () => {
  it("reads requests, failures and plans as waiting on the user", () => {
    expect(resolveStatusColumn(thread("a", { hasPendingApprovals: true }))).toBe("attention");
    expect(resolveStatusColumn(thread("b", { hasPendingUserInput: true }))).toBe("attention");
    expect(
      resolveStatusColumn(
        thread("c", {
          runtime: runtime("failed"),
          latestRun: run("failed", "2026-03-09T11:00:00.000Z"),
          lastVisitedAt: "2026-03-09T10:00:00.000Z",
        }),
      ),
    ).toBe("attention");
    expect(
      resolveStatusColumn(
        thread("d", {
          interactionMode: "plan",
          hasActionableProposedPlan: true,
          latestRun: run("completed", "2026-03-09T11:00:00.000Z"),
        }),
      ),
    ).toBe("attention");
  });

  it("splits finished threads by whether the user has seen the result", () => {
    const finished = { latestRun: run("completed", "2026-03-09T11:00:00.000Z") };
    expect(
      resolveStatusColumn(thread("a", { ...finished, lastVisitedAt: "2026-03-09T10:00:00.000Z" })),
    ).toBe("done");
    expect(
      resolveStatusColumn(thread("b", { ...finished, lastVisitedAt: "2026-03-09T11:30:00.000Z" })),
    ).toBe("idle");
    // A seen failure is over.
    expect(
      resolveStatusColumn(
        thread("c", {
          runtime: runtime("failed"),
          latestRun: run("failed", "2026-03-09T11:00:00.000Z"),
          lastVisitedAt: "2026-03-09T11:30:00.000Z",
        }),
      ),
    ).toBe("idle");
  });

  it("keeps a thread blocked on its own subs at work", () => {
    expect(resolveStatusColumn(thread("a", { runtime: runtime("running") }))).toBe("working");
    expect(
      resolveStatusColumn(thread("b", { runtime: runtime("running"), blockedOnThreadWait: true })),
    ).toBe("working");
  });
});

describe("buildStatusBoard", () => {
  it("folds subs into their top thread, except the ones waiting on the user", () => {
    const parent = thread("parent", {
      runtime: runtime("running"),
      blockedOnThreadWait: true,
      pendingSubagentRequest: "approval",
    });
    const finished = { latestRun: run("completed", "2026-03-09T11:00:00.000Z") };
    const result = board([
      parent,
      sub("sub-a", "parent", { runtime: runtime("running") }),
      sub("sub-b", "parent", { ...finished, lastVisitedAt: "2026-03-09T10:00:00.000Z" }),
      sub("sub-c", "parent", { hasPendingApprovals: true }),
      sub("sub-d", "parent", { hasPendingUserInput: true }),
      sub("sub-e", "parent"),
      sub("nested", "sub-e"),
    ]);
    expect(shape(result)).toEqual({
      // The subs ask; their parent, which repeats the request, stays at work.
      attention: [`attention:${key("parent")} [sub-c,sub-d]`],
      working: ["parent {sub-a,sub-e,nested,sub-b}"],
      done: [],
      continue: [],
      idle: [],
    });
    expect(statusNeedsYouCount(result)).toBe(2);
  });

  it("keeps a sub that asks on its own card under its parent", () => {
    const result = board([thread("parent"), sub("sub", "parent", { hasPendingUserInput: true })]);
    expect(shape(result).attention).toEqual(["sub"]);
    const lone = result.attention[0];
    expect(lone?.kind === "thread" ? lone.parent?.id : null).toBe("parent");
  });

  it("moves a family whose sub is still at work out of ready to settle", () => {
    const finished = { latestRun: run("completed", "2026-03-09T11:00:00.000Z") };
    const result = board(
      [
        thread("idle", { ...finished, lastVisitedAt: "2026-03-09T11:30:00.000Z" }),
        sub("running", "idle", { runtime: runtime("running") }),
        thread("unread", { ...finished, lastVisitedAt: "2026-03-09T10:00:00.000Z" }),
        sub("also-running", "unread", { runtime: runtime("running") }),
      ],
      {},
    );
    expect(shape(result)).toEqual({
      attention: [],
      working: ["idle {running}"],
      // An unread result still waits on the user.
      done: ["unread {also-running}"],
      continue: [],
      idle: [],
    });
  });

  it("groups subs whose top thread is not listed by parent and column", () => {
    const result = board(
      [
        thread("hidden"),
        sub("sub-a", "hidden", { runtime: runtime("running") }),
        sub("sub-b", "hidden", { runtime: runtime("running") }),
      ],
      {
        hiddenThreadKeys: new Set([
          threadKey({ environmentId: env, threadId: ThreadId.make("hidden") }),
        ]),
      },
    );
    expect(shape(result).working).toEqual([`working:${key("hidden")} [sub-a,sub-b]`]);
  });

  it("keeps a parent's request when no shown sub carries it", () => {
    const parent = thread("parent", { pendingSubagentRequest: "user_input" });
    expect(shape(board([parent])).attention).toEqual(["parent"]);
  });

  it("leaves out parked threads and their subs, but never a request", () => {
    const later = "2026-03-10T09:00:00.000Z";
    const result = board([
      thread("settled", { settledOverride: "settled", settledAt: "2026-03-09T11:00:00.000Z" }),
      thread("snoozed", { snoozedUntil: later, snoozedAt: "2026-03-09T11:00:00.000Z" }),
      sub("settled-sub", "settled", { runtime: runtime("running") }),
      sub("asking-sub", "settled", { hasPendingUserInput: true }),
      thread("archived", { archivedAt: "2026-03-09T11:00:00.000Z", runtime: runtime("running") }),
      thread("active"),
      // A finished sub settles itself but stays listed under its open parent.
      sub("settled-under-active", "active", {
        settledOverride: "settled",
        settledAt: "2026-03-09T11:00:00.000Z",
      }),
    ]);
    expect(shape(result)).toEqual({
      attention: ["asking-sub"],
      working: [],
      done: [],
      continue: [],
      idle: ["active {settled-under-active}"],
    });
  });

  it("counts finished subs the shell left out with their top thread", () => {
    const idleSubagents = new Map([
      [
        key("parent"),
        {
          threadKeys: [key("loaded"), key("gone-1"), key("gone-2")],
          failedThreadKeys: new Set([key("gone-2")]),
          providerInstanceIds: [codex],
        },
      ],
      [
        key("settled"),
        {
          threadKeys: [key("gone-3")],
          failedThreadKeys: new Set<string>(),
          providerInstanceIds: [],
        },
      ],
    ]);
    const result = board(
      [
        thread("parent"),
        sub("loaded", "parent"),
        thread("settled", { settledOverride: "settled", settledAt: "2026-03-09T11:00:00.000Z" }),
      ],
      { idleSubagents },
    );
    expect(shape(result).idle).toEqual(["parent {loaded +2}"]);
  });

  it("leaves out side chats, workflow steps and hidden threads", () => {
    const result = board(
      [
        thread("parent"),
        thread("side", {
          lineage: {
            rootThreadId: ThreadId.make("parent"),
            parentThreadId: ThreadId.make("parent"),
            relationshipToParent: "fork",
            sideChat: true,
          },
        }),
        thread("hidden"),
      ],
      {
        hiddenThreadKeys: new Set([
          threadKey({ environmentId: env, threadId: ThreadId.make("hidden") }),
        ]),
      },
    );
    expect(shape(result).idle).toEqual(["parent"]);
  });

  it("splits idle threads by whether their latest run left a next step open", () => {
    const finished = run("completed", "2026-03-09T11:00:00.000Z");
    const seen = { latestRun: finished, lastVisitedAt: "2026-03-09T11:30:00.000Z" };
    const offer = (id: string, runId = finished.runId): NextStepOffer => ({
      threadId: ThreadId.make(id),
      runId,
      prompt: `continue ${id}`,
      stepCount: 1,
    });
    const nextSteps = nextStepOffersByThread([
      {
        environmentId: env,
        offers: [
          offer("open"),
          offer("unread"),
          offer("older-run", RunId.make("run-earlier")),
          offer("settled"),
        ],
      },
    ]);
    const result = board(
      [
        thread("open", seen),
        thread("unread", { latestRun: finished, lastVisitedAt: "2026-03-09T10:00:00.000Z" }),
        thread("older-run", seen),
        thread("settled", {
          ...seen,
          settledOverride: "settled",
          settledAt: "2026-03-09T11:40:00.000Z",
        }),
        thread("plain", seen),
      ],
      { nextSteps },
    );
    expect(shape(result)).toEqual({
      attention: [],
      working: [],
      done: ["unread"],
      continue: ["open"],
      idle: ["older-run", "plain"],
    });
    const [open] = result.continue;
    expect(open?.kind === "thread" ? open.nextStep?.prompt : null).toBe("continue open");
    // An unread result keeps its column and still shows the step.
    const [unread] = result.done;
    expect(unread?.kind === "thread" ? unread.nextStep?.prompt : null).toBe("continue unread");
  });
});

describe("nextNeedsYou", () => {
  const at = (minute: number) => `2026-03-09T11:${String(minute).padStart(2, "0")}:00.000Z`;
  const read = "2026-03-09T11:59:00.000Z";
  // Finished at `minute`; unread unless the user visited after it.
  const finished = (minute: number, visitedAt = "2026-03-09T10:00:00.000Z") => ({
    latestRun: run("completed", at(minute)),
    lastVisitedAt: visitedAt,
  });
  const offerFor = (id: string, minute: number): NextStepOffer => ({
    threadId: ThreadId.make(id),
    runId: run("completed", at(minute)).runId,
    prompt: `continue ${id}`,
    stepCount: 1,
  });
  const nextSteps = nextStepOffersByThread([
    { environmentId: env, offers: [offerFor("continue", 30)] },
  ]);
  const threads = [
    thread("asking-old", { hasPendingUserInput: true, ...finished(5, read) }),
    thread("asking-new", { hasPendingApprovals: true, ...finished(20, read) }),
    thread("done-old", finished(10)),
    thread("done-new", finished(40)),
    thread("continue", finished(30, read)),
    thread("working", { runtime: runtime("running") }),
    thread("idle", finished(50, read)),
    thread("parent", finished(1, read)),
    sub("sub-a", "parent", { hasPendingUserInput: true, ...finished(15, read) }),
    sub("sub-b", "parent", { hasPendingUserInput: true, ...finished(25, read) }),
  ];
  const ids = (keys: ReadonlyArray<string | null>) =>
    keys.map((each) => (each === null ? null : each.slice(each.indexOf(":") + 1)));

  it("goes through needs you, just finished, then to continue, newest first in each", () => {
    const result = board(threads, { nextSteps });
    expect(ids(nextNeedsYouOrder(result))).toEqual([
      "sub-b",
      "asking-new",
      "sub-a",
      "asking-old",
      "done-new",
      "done-old",
      "continue",
    ]);
    // Grouped subs count one each; to continue and in progress are not counted.
    expect(statusNeedsYouCount(result)).toBe(6);
  });

  it("opens the thread after the current one and wraps, never the current one", () => {
    const result = board(threads, { nextSteps });
    expect(ids([nextNeedsYou(result, null)])).toEqual(["sub-b"]);
    expect(ids([nextNeedsYou(result, key("idle"))])).toEqual(["sub-b"]);
    expect(ids([nextNeedsYou(result, key("asking-new"))])).toEqual(["sub-a"]);
    expect(ids([nextNeedsYou(result, key("continue"))])).toEqual(["sub-b"]);

    const alone = board([thread("asking", { hasPendingUserInput: true }), thread("idle")]);
    expect(nextNeedsYou(alone, key("asking"))).toBeNull();
    expect(nextNeedsYou(board([thread("idle")]), null)).toBeNull();
  });

  it("resumes after a finished thread that opening it marked read", () => {
    const before = board(threads, { nextSteps });
    const previousOrder = nextNeedsYouOrder(before);
    // Opening done-new reads it, so it leaves the board.
    const after = board(
      threads.map((each) => (each.id === "done-new" ? { ...each, lastVisitedAt: read } : each)),
      { nextSteps },
    );
    expect(ids([nextNeedsYou(after, key("done-new"), previousOrder)])).toEqual(["done-old"]);
    // Without the order it came from, the walk starts over.
    expect(ids([nextNeedsYou(after, key("done-new"))])).toEqual(["sub-b"]);
    // Nothing left after it: back to the top.
    const lastRead = board(
      threads.map((each) =>
        each.id === "continue" ? { ...each, latestRun: run("completed", at(31)) } : each,
      ),
    );
    expect(ids([nextNeedsYou(lastRead, key("continue"), previousOrder)])).toEqual(["sub-b"]);
  });
});

describe("statusBoardForProject", () => {
  it("keeps one project's cards, a sub group going by its parent's project", () => {
    const other = ProjectId.make("project-other");
    const result = board([
      thread("mine", { hasPendingApprovals: true }),
      thread("theirs", { projectId: other, hasPendingApprovals: true }),
      thread("parent", { projectId: other, runtime: runtime("running") }),
      sub("sub-a", "parent", { runtime: runtime("running") }),
      sub("sub-b", "parent", { runtime: runtime("running") }),
    ]);
    expect(statusBoardForProject(result, null)).toBe(result);
    expect(
      shape(statusBoardForProject(result, scopedProjectKey(scopeProjectRef(env, other)))),
    ).toEqual({
      attention: ["theirs"],
      working: ["parent {sub-a,sub-b}"],
      done: [],
      continue: [],
      idle: [],
    });
    expect(
      shape(statusBoardForProject(result, scopedProjectKey(scopeProjectRef(env, base.projectId))))
        .attention,
    ).toEqual(["mine"]);
  });
});

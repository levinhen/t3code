import type { NextStepOffer } from "@t3tools/contracts/backlog";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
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
  startNeedsYouRound,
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
    source: { ...base.source, createdBy: "agent" },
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
  it("keeps a member's question on its host alongside a separate helper approval", () => {
    const child = sub("member", "host", { hasPendingUserInput: true });
    const member = {
      ...child,
      source: { ...child.source, lineage: child.lineage, createdBy: "user" as const },
    };
    const helper = sub("helper", "host", { hasPendingApprovals: true });
    const result = board([thread("host", { pendingSubagentRequest: "approval" }), member, helper]);
    expect(shape(result).attention.toSorted()).toEqual(["helper", "host"]);
    expect(result.attention.find((card) => card.key === key("host"))).toMatchObject({
      kind: "thread",
      thread: { pendingSubagentRequest: "user_input" },
      subs: [],
      unloadedSubCount: 0,
    });
  });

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

  it("goes through needs you, just finished, then to continue, as the page lists them", () => {
    const result = board(threads, { nextSteps });
    expect(ids(nextNeedsYouOrder(result))).toEqual([
      "sub-b",
      "sub-a",
      "asking-new",
      "asking-old",
      "done-new",
      "done-old",
      "continue",
    ]);
    // Grouped subs count one each; to continue and in progress are not counted.
    expect(statusNeedsYouCount(result)).toBe(6);
  });

  /** The threads a walk opens in turn, each jump starting from the thread the last one opened. */
  const walk = (
    boards: ReadonlyArray<StatusBoard>,
    from: string | null,
    round = startNeedsYouRound(),
  ) => {
    let current = from;
    return ids(
      boards.map((each) => {
        const step = nextNeedsYou(each, current, round);
        round = step.round;
        current = step.key ?? current;
        return step.key;
      }),
    );
  };
  const readThread = (id: string) => (each: EnvironmentThreadShell) =>
    each.id === id ? { ...each, lastVisitedAt: read } : each;

  it("starts at the top of the board wherever the user is, never at the current thread", () => {
    const result = board(threads, { nextSteps });
    expect(walk([result], null)).toEqual(["sub-b"]);
    expect(walk([result], key("idle"))).toEqual(["sub-b"]);
    expect(walk([result], key("continue"))).toEqual(["sub-b"]);
    expect(walk([result], key("sub-b"))).toEqual(["sub-a"]);

    const alone = board([thread("asking", { hasPendingUserInput: true }), thread("idle")]);
    expect(walk([alone], key("asking"))).toEqual([null]);
    expect(walk([board([thread("idle")])], null)).toEqual([null]);
  });

  it("goes down the board without repeating a thread that still waits, then starts over", () => {
    const result = board([threads[0]!, threads[1]!, threads[4]!], { nextSteps });
    expect(walk([result, result, result, result, result], null)).toEqual([
      "asking-new",
      "asking-old",
      "continue",
      "asking-new",
      "asking-old",
    ]);
  });

  it("keeps to just finished after opening one moves it to To continue", () => {
    const offers = nextStepOffersByThread([
      { environmentId: env, offers: [offerFor("done-new", 40), offerFor("continue", 30)] },
    ]);
    const unread = threads.filter((each) => /^(done|continue)/.test(each.id));
    const opened = unread.map(readThread("done-new"));
    expect(
      walk(
        [
          board(unread, { nextSteps: offers }),
          board(opened, { nextSteps: offers }),
          board(opened.map(readThread("done-old")), { nextSteps: offers }),
        ],
        null,
      ),
    ).toEqual(["done-new", "done-old", "continue"]);
  });

  it("goes back to an opened thread once it waits with something new", () => {
    const asked = (id: string, pendingUserInputAt: string) =>
      thread(id, { hasPendingUserInput: true, pendingUserInputAt, ...finished(5, read) });
    const before = board([asked("asking", at(6)), threads[4]!, threads[2]!], { nextSteps });
    const after = board([asked("asking", at(50)), threads[4]!, threads[2]!], { nextSteps });
    expect(walk([before, before, after], null)).toEqual(["asking", "done-old", "asking"]);
  });

  it("finishes the project a round starts in before the others", () => {
    const other = ProjectId.make("project-other");
    const result = board([
      thread("mine", { hasPendingApprovals: true, ...finished(40, read) }),
      thread("theirs-asking", {
        projectId: other,
        hasPendingApprovals: true,
        ...finished(30, read),
      }),
      thread("theirs-done", { projectId: other, ...finished(20) }),
    ]);
    const round = startNeedsYouRound(scopedProjectKey(scopeProjectRef(env, other)));
    expect(walk([result, result, result], null, round)).toEqual([
      "theirs-asking",
      "theirs-done",
      "mine",
    ]);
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

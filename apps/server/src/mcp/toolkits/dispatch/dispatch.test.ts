import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { EnvironmentId, NodeId, ProjectId, TaskGroupId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationTaskGroupShell } from "@t3tools/contracts/orchestrationTaskGroup";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as TaskGroupStore from "../../../orchestration-v2/TaskGroupStore.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import {
  type ContinueParams,
  type DispatchPorts,
  type MainParams,
  runDispatch,
  type SubParams,
} from "./dispatch.ts";
import { DispatchInput, type DispatchItem, type DispatchResult } from "./tools.ts";

const HERE = EnvironmentId.make("environment-here");
const scope: McpInvocationContext.McpInvocationScope = {
  environmentId: HERE,
  capabilities: new Set(),
  issuedAt: 0,
  requestNamespace: "thread:parent",
  thread: {
    threadId: ThreadId.make("parent"),
    providerSessionId: "session",
    providerInstanceId: ProviderInstanceId.make("claudeAgent"),
  },
  client: undefined,
};

const group = (id: string, archivedAt: string | null = null): OrchestrationTaskGroupShell => ({
  id: TaskGroupId.make(id),
  title: id,
  hasCustomTitle: true,
  color: "blue",
  pinnedAt: null,
  pinOrderKey: null,
  archivedAt,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
});

/** Fake ports that record what each item ran with, and the task group a main item launched in. */
const fakes = (
  options: {
    readonly failMain?: string;
    readonly groups?: boolean;
    readonly screens?: { readonly refused?: string };
  } = {},
) => {
  const boundScreens: Array<readonly [string, ThreadId]> = [];
  const subs: Array<SubParams> = [];
  const continued: Array<ContinueParams> = [];
  const started = (n: number, prefix: string) => ({
    taskId: NodeId.make(`${prefix}-${n}`),
    childThreadId: ThreadId.make(`child-${n}`),
    childRunId: null,
    childNodeId: NodeId.make(`node-${n}`),
    status: "starting" as const,
    workState: "working" as const,
    hasPendingChildRuns: false,
    latestTerminalRunId: null,
    latestTerminalStatus: null,
    latestTerminalSummary: null,
    latestTerminalResultContextTransferId: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
    model: null,
    summary: null,
    resultContextTransferId: null,
    hasPendingQuestion: false,
    pendingApproval: null,
    waitTimedOut: false,
  });
  const mains: Array<{ params: MainParams; taskGroup: TaskGroupId | null | undefined }> = [];
  const created: Array<{ taskGroupId: TaskGroupId | undefined; title: string; room: boolean }> = [];
  const known = new Map([
    ["open", group("open")],
    ["done", group("done", "2026-12-02T00:00:00.000Z")],
  ]);
  const ports: DispatchPorts<never, never> = {
    sub: (params) =>
      Effect.sync(() => {
        subs.push(params);
        return started(subs.length, "task");
      }),
    continueSub: (params) =>
      Effect.sync(() => {
        continued.push(params);
        return started(continued.length, "follow-up");
      }),
    main: (params) =>
      Effect.gen(function* () {
        if (params.title === options.failMain)
          return yield* new OrchestratorMcpFailure({
            code: "provider_unavailable",
            message: "Grok is not installed.",
          });
        mains.push({ params, taskGroup: yield* TaskGroupStore.LaunchTaskGroup });
        return {
          threadId: ThreadId.make(`thread-${mains.length}`),
          projectId: ProjectId.make("project"),
          modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "opus" },
          runId: null,
          status: null,
        };
      }),
    screens:
      options.screens === undefined
        ? undefined
        : {
            prepare: ({ screen, task }) =>
              screen === options.screens!.refused
                ? Effect.fail(
                    new OrchestratorMcpFailure({ code: "invalid_request", message: "Not yet." }),
                  )
                : Effect.succeed({ task: `${task} [canvas rules]`, step: null }),
            start: ({ screen, childThreadId }) =>
              Effect.sync(() => {
                boundScreens.push([screen, childThreadId]);
              }),
          },
    taskGroups:
      options.groups === false
        ? undefined
        : {
            get: (id) => Effect.succeed(known.get(id)),
            create: (input) =>
              Effect.sync(() => {
                created.push(input);
                return input.taskGroupId ?? TaskGroupId.make(`new-${created.length}`);
              }),
          },
  };
  return { ports, subs, continued, mains, created, boundScreens };
};

const run = (input: DispatchInput, ports: DispatchPorts<never, never>) =>
  runDispatch(input, ports).pipe(
    Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    Effect.provide(NodeCrypto.layer),
  );

const sub = (task: string, extra: Partial<DispatchItem> = {}): DispatchItem => ({
  kind: "sub",
  task,
  ...extra,
});
const main = (title: string, extra: Partial<DispatchItem> = {}): DispatchItem => ({
  kind: "main",
  title,
  message: `Do ${title}.`,
  ...extra,
});

const errorOf = (result: DispatchResult["results"][number]) =>
  "error" in result ? result.error : undefined;

describe("t3_dispatch", () => {
  it("guides a retry when a client replaces a task object with a placeholder", () => {
    const decode = Schema.decodeUnknownSync(Schema.toCodecJson(DispatchInput));
    const review = sub("Review the diff.", { target: { model: "reviewer" } });
    for (const placeholder of [0, null, true]) {
      expect(() => decode({ tasks: [review, placeholder] })).toThrow(
        /JSON string.*\n.*\["tasks"\]\[1\]/,
      );
    }
    expect(() => decode({ tasks: ["PLACEHOLDER"] })).toThrow(/JSON string/);
    expect(() => decode({ tasks: ['{"kind":"unknown"}'] })).toThrow(/\["kind"\]/);
    const docs = main("Docs");
    expect(decode({ tasks: [JSON.stringify(review), docs] })).toEqual({ tasks: [review, docs] });
  });

  it.effect("runs each item as its kind, in order, with only that kind's fields", () =>
    Effect.gen(function* () {
      const { ports, subs, mains } = fakes();
      const { results } = yield* run(
        {
          tasks: [
            sub("Review the diff.", { title: "Review", isolation: "worktree" }),
            main("Docs", { runtimeMode: "inherit", interactionMode: "plan" }),
          ],
        },
        ports,
      );
      expect(results.map((result) => result.kind)).toEqual(["sub", "main"]);
      expect(results[0]).toMatchObject({ kind: "sub", taskId: "task-1" });
      expect(results[1]).toMatchObject({ kind: "main", threadId: "thread-1" });
      expect(subs).toEqual([
        {
          task: "Review the diff.",
          title: "Review",
          isolation: "worktree",
          wakeGroup: "default",
        },
      ]);
      // `inherit` is the launch's own default, so it is left out.
      expect(mains[0]?.params).toEqual({
        title: "Docs",
        message: "Do Docs.",
        interactionMode: "plan",
      });
    }),
  );

  it.effect("puts subs without a wakeGroup in this turn's default group", () =>
    Effect.gen(function* () {
      const { ports, subs } = fakes();
      yield* run(
        {
          tasks: [
            sub("One.", { wakeGroup: "review" }),
            sub("Two.", { wakeGroup: "review" }),
            sub("Three."),
          ],
        },
        ports,
      );
      expect(subs.map((params) => params.wakeGroup)).toEqual(["review", "review", "default"]);
    }),
  );

  it.effect("passes a sub's report on, and refuses it for a sub in a linked environment", () =>
    Effect.gen(function* () {
      const { ports, subs } = fakes();
      const { results } = yield* run(
        {
          tasks: [
            sub("Here.", { report: "Files changed." }),
            sub("There.", {
              report: "Files changed.",
              target: { environmentId: EnvironmentId.make("environment-box") },
            }),
          ],
        },
        ports,
      );
      expect(subs.map((params) => params.report)).toEqual(["Files changed."]);
      expect(errorOf(results[1]!)?.message).toContain("`report` is not available");
    }),
  );

  it.effect("sends a sub you started more work by taskId instead of starting one", () =>
    Effect.gen(function* () {
      const { ports, subs, continued } = fakes();
      const taskId = NodeId.make("task-earlier");
      const result = yield* run(
        {
          tasks: [
            sub("Retry, and skip the flaky test.", { taskId, replace: true, report: "Results." }),
            sub("Also update the docs.", { taskId }),
          ],
          clientRequestId: "batch",
        },
        ports,
      );
      expect(subs).toEqual([]);
      expect(continued).toEqual([
        {
          taskId,
          task: "Retry, and skip the flaky test.",
          replace: true,
          report: "Results.",
          clientRequestId: "batch#0",
        },
        { taskId, task: "Also update the docs.", replace: false, clientRequestId: "batch#1" },
      ]);
      expect(result.results.map((item) => ("taskId" in item ? item.taskId : null))).toEqual([
        "follow-up-1",
        "follow-up-2",
      ]);
    }),
  );

  it.effect("refuses new-sub fields with taskId, and replace without it", () =>
    Effect.gen(function* () {
      const { ports, subs, continued } = fakes();
      const taskId = NodeId.make("task-earlier");
      const result = yield* run(
        {
          tasks: [
            sub("Go on.", { taskId, target: { model: "gpt-5.4" }, wakeGroup: "later" }),
            sub("Start over.", { replace: true }),
            main("Elsewhere", { taskId }),
          ],
        },
        ports,
      );
      expect(errorOf(result.results[0]!)?.message).toMatch(/`target`, `wakeGroup` start a new sub/);
      expect(errorOf(result.results[1]!)?.message).toMatch(/`replace` needs `taskId`/);
      expect(errorOf(result.results[2]!)?.message).toMatch(/`taskId` is for kind 'sub'/);
      expect([subs, continued]).toEqual([[], []]);
    }),
  );

  it.effect("refuses a field of the other kind by name, and starts nothing for that item", () =>
    Effect.gen(function* () {
      const { ports, subs, mains } = fakes();
      const { results } = yield* run(
        {
          tasks: [
            sub("Brief", {
              message: "Hello",
              workspaceStrategy: { type: "worktree", baseRef: "main" },
            }),
            main("Thread", { task: "Brief", isolation: "worktree" }),
            { kind: "sub" },
            { kind: "main", message: "No title" },
            main("Fine"),
          ],
        },
        ports,
      );
      const messages = results.map((result) => errorOf(result)?.message);
      expect(messages[0]).toContain(
        "`message`, `workspaceStrategy` are for kind 'main', not 'sub'; a sub's brief goes in `task`; for sub, use `isolation`.",
      );
      expect(messages[1]).toContain(
        "`task`, `isolation` are for kind 'sub', not 'main'; a main thread's first prompt goes in `message`",
      );
      expect(messages[2]).toContain("needs `task`");
      expect(messages[3]).toContain("needs `title`");
      expect(
        messages.slice(0, 4).every((message) => message?.includes("Nothing was started")),
      ).toBe(true);
      expect(results.slice(0, 4).map((result) => errorOf(result)?.code)).toEqual([
        "invalid_request",
        "invalid_request",
        "invalid_request",
        "invalid_request",
      ]);
      expect(results[4]).toMatchObject({ kind: "main", threadId: "thread-1" });
      expect(subs).toEqual([]);
      expect(mains.map((launch) => launch.params.title)).toEqual(["Fine"]);
    }),
  );

  it.effect("ignores the empty values clients send for unset fields of the other kind", () =>
    Effect.gen(function* () {
      const { ports, subs } = fakes();
      const { results } = yield* run(
        {
          tasks: [
            sub("Brief", {
              message: "",
              projectId: undefined,
              attachments: [],
              scratch: false,
              taskGroup: "inherit",
            }),
          ],
        },
        ports,
      );
      expect(errorOf(results[0]!)).toBeUndefined();
      expect(subs).toEqual([{ task: "Brief", wakeGroup: "default" }]);
    }),
  );

  it.effect("a failed item does not stop the rest, and nothing started is undone", () =>
    Effect.gen(function* () {
      const { ports, subs, mains } = fakes({ failMain: "Grok" });
      const { results } = yield* run(
        { tasks: [sub("One"), main("Grok"), main("Opus"), sub("Two")] },
        ports,
      );
      expect(errorOf(results[1]!)).toEqual({
        code: "provider_unavailable",
        message: "Grok is not installed.",
      });
      expect(results.filter((result) => errorOf(result) === undefined)).toHaveLength(3);
      expect(subs.map((params) => params.task)).toEqual(["One", "Two"]);
      expect(mains.map((launch) => launch.params.title)).toEqual(["Opus"]);
    }),
  );

  it.effect("gives each item its own key under the batch's clientRequestId", () =>
    Effect.gen(function* () {
      const { ports, subs, mains } = fakes();
      yield* run({ clientRequestId: "batch-1", tasks: [sub("One"), main("Two")] }, ports);
      expect(subs[0]?.clientRequestId).toBe("batch-1#0");
      expect(mains[0]?.params.clientRequestId).toBe("batch-1#1");
      const none = fakes();
      yield* run({ tasks: [sub("One")] }, none.ports);
      expect(none.subs[0]?.clientRequestId).toBeUndefined();
    }),
  );

  it.effect("launches a main item in the group it names, none, or the caller's by default", () =>
    Effect.gen(function* () {
      const { ports, mains } = fakes();
      const { results } = yield* run(
        {
          tasks: [
            main("Default"),
            main("Inherit", { taskGroup: "inherit" }),
            main("Ungrouped", { taskGroup: "none" }),
            main("Named", { taskGroup: { id: TaskGroupId.make("open") } }),
          ],
        },
        ports,
      );
      expect(mains.map((launch) => launch.taskGroup)).toEqual([undefined, undefined, null, "open"]);
      expect(results[3]).toMatchObject({ taskGroupId: "open" });
      expect(results[0]).not.toHaveProperty("taskGroupId");
    }),
  );

  it.effect("refuses a missing or completed group, and a group when groups are unavailable", () =>
    Effect.gen(function* () {
      const { ports, mains } = fakes();
      const { results } = yield* run(
        {
          tasks: [
            main("Missing", { taskGroup: { id: TaskGroupId.make("gone") } }),
            main("Done", { taskGroup: { id: TaskGroupId.make("done") } }),
          ],
        },
        ports,
      );
      expect(errorOf(results[0]!)?.message).toContain("Task group gone was not found.");
      expect(errorOf(results[1]!)?.message).toContain("Task group done is completed.");
      expect(mains).toEqual([]);

      const without = fakes({ groups: false });
      const unavailable = yield* run(
        { tasks: [main("New", { taskGroup: { new: { title: "Launch" } } }), main("Plain")] },
        without.ports,
      );
      expect(errorOf(unavailable.results[0]!)?.message).toBe("Task groups are unavailable here.");
      expect(without.mains.map((launch) => launch.params.title)).toEqual(["Plain"]);
    }),
  );

  it.effect("makes one new group per title, with room chat unless room is false", () =>
    Effect.gen(function* () {
      const { ports, mains, created } = fakes();
      const { results } = yield* run(
        {
          tasks: [
            main("A", { taskGroup: { new: { title: "Launch" } } }),
            main("B", { taskGroup: { new: { title: "Launch" } } }),
            main("C", { taskGroup: { new: { title: "Quiet", room: false } } }),
          ],
        },
        ports,
      );
      expect(created).toEqual([
        { taskGroupId: undefined, title: "Launch", room: true },
        { taskGroupId: undefined, title: "Quiet", room: false },
      ]);
      expect(mains.map((launch) => launch.taskGroup)).toEqual(["new-1", "new-1", "new-2"]);
      expect(
        results.map((result) => ("taskGroupId" in result ? result.taskGroupId : null)),
      ).toEqual(["new-1", "new-1", "new-2"]);
    }),
  );

  it.effect("reuses the same new group id when a batch is retried with its clientRequestId", () =>
    Effect.gen(function* () {
      const input: DispatchInput = {
        clientRequestId: "retry-me",
        tasks: [main("A", { taskGroup: { new: { title: "Launch" } } })],
      };
      const first = fakes();
      const second = fakes();
      yield* run(input, first.ports);
      yield* run(input, second.ports);
      const id = first.created[0]?.taskGroupId;
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(second.created[0]?.taskGroupId).toBe(id);
      const other = fakes();
      yield* run({ ...input, clientRequestId: "another" }, other.ports);
      expect(other.created[0]?.taskGroupId).not.toBe(id);
    }),
  );

  it.effect("refuses a task group for a thread in a linked environment", () =>
    Effect.gen(function* () {
      const { ports, mains } = fakes();
      const there = EnvironmentId.make("environment-vps");
      const { results } = yield* run(
        {
          tasks: [
            main("Remote", { environmentId: there, taskGroup: { new: { title: "Launch" } } }),
            main("Remote plain", { environmentId: there }),
            main("Local", { environmentId: HERE, taskGroup: "none" }),
          ],
        },
        ports,
      );
      expect(errorOf(results[0]!)?.message).toContain("omit it with `environmentId`");
      expect(mains.map((launch) => launch.params.title)).toEqual(["Remote plain", "Local"]);
    }),
  );

  it.effect("starts a screen's sub with the canvas rules and tells the canvas which thread", () =>
    Effect.gen(function* () {
      const { ports, subs, boundScreens } = fakes({ screens: { refused: "Settings" } });
      const { results } = yield* run(
        {
          tasks: [
            { kind: "sub", task: "Email and password.", screen: "Sign in" },
            { kind: "sub", task: "Switches.", screen: "Settings" },
            { kind: "sub", task: "Again.", screen: "Sign in" },
            { kind: "sub", task: "Check the copy." },
          ],
        },
        ports,
      );
      expect(subs.map(({ task, title }) => [title, task])).toEqual([
        ["Sign in", "Email and password. [canvas rules]"],
        [undefined, "Check the copy."],
      ]);
      expect(boundScreens).toEqual([["Sign in", "child-1"]]);
      expect(errorOf(results[1]!)?.message).toContain("Not yet.");
      expect(errorOf(results[2]!)?.message).toContain("Another item of this call");
    }),
  );

  it.effect("keeps a screen's sub in the checkout the canvas shows", () =>
    Effect.gen(function* () {
      const { ports, subs } = fakes({ screens: {} });
      const screen = "Sign in";
      const { results } = yield* run(
        {
          tasks: [
            { kind: "sub", task: "x", screen, isolation: "worktree" },
            {
              kind: "sub",
              task: "x",
              screen,
              target: { environmentId: EnvironmentId.make("environment-vps") },
            },
            { kind: "sub", task: "x", screen, taskId: NodeId.make("task-9") },
            main("Thread", { screen }),
          ],
        },
        ports,
      );
      expect(subs).toEqual([]);
      expect(results.map((result) => errorOf(result)?.message)).toEqual([
        expect.stringContaining("omit `isolation`"),
        expect.stringContaining("linked one cannot make `screen`"),
        expect.stringContaining("`screen` starts a new sub"),
        expect.stringContaining("`screen` is for kind 'sub'"),
      ]);
    }),
  );
});

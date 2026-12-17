import { describe, expect, it } from "vite-plus/test";

import { summarizeT3ToolCalls, type T3ToolSummaryCall } from "./t3ToolSummary.ts";

function completed(input: unknown, output?: unknown): T3ToolSummaryCall {
  return { input, output, outcome: "completed" };
}

describe("summarizeT3ToolCalls", () => {
  it("excludes failed and unfinished sends even if the provider reports completed", () => {
    const calls: T3ToolSummaryCall[] = [
      completed({ threadId: "success" }, { messageId: "ok", threadId: "success" }),
      completed(
        { threadId: "failed" },
        { isError: true, structuredContent: { threadId: "failed" } },
      ),
      completed({ threadId: "failed" }, [
        { type: "text", text: JSON.stringify({ _tag: "OrchestratorMcpFailure" }) },
      ]),
      { input: { threadId: "cancelled" }, output: undefined, outcome: "unfinished" },
    ];
    expect(summarizeT3ToolCalls("thread-send", calls)).toEqual({
      label: "Sent 1 message to 1 thread",
      failedCount: 2,
    });
    expect(summarizeT3ToolCalls("thread-send", [calls[1]!])).toEqual({
      label: "Tried to send 1 message to 1 thread",
      failedCount: 1,
    });
  });

  it("counts a t3_dispatch call's items by what each one started", () => {
    const sub = { kind: "sub", task: "Review" };
    const main = { kind: "main", title: "Docs", message: "Write docs" };
    const refused = { kind: "sub", error: { code: "invalid_request", message: "No task." } };
    expect(
      summarizeT3ToolCalls("delegate", [
        completed({ tasks: [sub, sub] }, { results: [{ kind: "sub", taskId: "task-1" }, refused] }),
      ]).label,
    ).toBe("Delegated 1 task");
    expect(
      summarizeT3ToolCalls("delegate", [
        { input: { tasks: [sub, sub] }, output: undefined, outcome: "unfinished" },
      ]).label,
    ).toBe("Tried to delegate 2 tasks");
    expect(
      summarizeT3ToolCalls("dispatch", [
        completed(
          { tasks: [sub, main, sub] },
          {
            results: [
              { kind: "sub", taskId: "task-1" },
              { kind: "main", threadId: "t-1" },
              refused,
            ],
          },
        ),
      ]).label,
    ).toBe("Started 2 agents");
    expect(
      summarizeT3ToolCalls("thread-create", [
        completed(
          { tasks: [main, main] },
          { results: [{ kind: "main", threadId: "t-1" }, refused] },
        ),
      ]).label,
    ).toBe(summarizeT3ToolCalls("thread-create", [completed({}, { threadId: "t-1" })]).label);
  });

  it("does not confuse a child's failure or wait timeout with failure of the orchestration call", () => {
    const failedChild = { taskId: "task-1", status: "failed", summary: "command not found" };
    expect(
      summarizeT3ToolCalls("delegate", [completed({}, failedChild), completed({}, failedChild)]),
    ).toEqual({
      label: "Delegated 1 task",
      failedCount: 0,
    });
    expect(
      summarizeT3ToolCalls(
        "task-status",
        Array.from({ length: 4 }, () => completed({ taskId: "task-1" }, failedChild)),
      ).label,
    ).toBe("Checked task status 4 times");
    expect(
      summarizeT3ToolCalls("thread-wait", [
        completed({ threadId: "thread-1" }, { threadId: "thread-1", timedOut: true }),
      ]),
    ).toEqual({
      label: "Waited on 1 thread",
      failedCount: 0,
    });
  });
});

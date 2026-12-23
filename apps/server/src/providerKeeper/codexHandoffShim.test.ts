import { isKeptIdleTurnId } from "@t3tools/provider-core/server/ProcessKeeper";
import { describe, expect, it } from "vite-plus/test";

import { type CodexHandoffSnapshot, makeCodexHandoffShim } from "./codexHandoffShim.ts";

type Json = Record<string, unknown>;
const line = (message: Json) => JSON.stringify(message);
const parsed = (lines: ReadonlyArray<string>) => lines.map((text) => JSON.parse(text) as unknown);

const T3_THREAD = "thread:t3";
const CONTINUED = new Set([T3_THREAD]);
const turn = { id: "turn-1", items: [], status: "inProgress", startedAt: 1_790_000_000 };
const delta = (text: string, threadId = "native-1") =>
  line({ method: "item/agentMessage/delta", params: { threadId, turnId: "turn-1", delta: text } });
const completed = (threadId = "native-1") =>
  line({ method: "turn/completed", params: { threadId, turn: { ...turn, status: "completed" } } });
const command = (
  method: string,
  turnId: string,
  threadId = "native-1",
  id = turnId === "turn-0" ? "call-0" : "call-1",
) =>
  line({
    method,
    params: {
      threadId,
      turnId,
      item: {
        type: "commandExecution",
        id,
        command: "vp run dev",
        processId: "42",
        status: method === "item/completed" ? "completed" : "inProgress",
      },
    },
  });
const output = (turnId: string) =>
  line({
    method: "item/commandExecution/outputDelta",
    params: { threadId: "native-1", turnId, itemId: "call-1", delta: "ready" },
  });

/** An app-server whose server initialized, started a thread for a T3 thread and runs a turn. */
const runningTurn = () => {
  const shim = makeCodexHandoffShim();
  shim.fromClient(line({ id: 1, method: "initialize", params: { clientInfo: {} } }));
  shim.fromAgent(line({ id: 1, result: { userAgent: "codex/0.156.1" } }));
  shim.fromClient(line({ method: "initialized" }));
  shim.fromClient(
    line({
      id: 2,
      method: "thread/start",
      params: { config: { "shell_environment_policy.set.T3CODE_THREAD_ID": T3_THREAD } },
    }),
  );
  shim.fromAgent(
    line({ id: 2, result: { thread: { id: "native-1", status: { type: "idle" } }, model: "m" } }),
  );
  shim.fromClient(line({ id: 3, method: "turn/start", params: { threadId: "native-1" } }));
  shim.fromAgent(line({ id: 3, result: { turn: { ...turn, startedAt: null } } }));
  shim.fromAgent(line({ method: "turn/started", params: { threadId: "native-1", turn } }));
  shim.fromAgent(
    line({
      method: "thread/status/changed",
      params: { threadId: "native-1", status: { type: "active" } },
    }),
  );
  expect(shim.fromAgent(delta("before")).toClient).toEqual([delta("before")]);
  return shim;
};

const adopt = (shim: ReturnType<typeof makeCodexHandoffShim>) => {
  expect(shim.holdBlocker(CONTINUED)).toBeUndefined();
  const next = makeCodexHandoffShim(
    JSON.parse(JSON.stringify(shim.snapshot())) as CodexHandoffSnapshot,
  );
  // Output the agent wrote before the successor initialized waits for it.
  expect(next.fromAgent(line({ method: "account/updated", params: {} })).toClient).toEqual([]);
  const initialized = next.fromClient(line({ id: 1, method: "initialize", params: {} }));
  expect(initialized.toAgent).toEqual([]);
  expect(parsed(initialized.toClient)).toEqual([
    { id: 1, result: { userAgent: "codex/0.156.1" } },
    { method: "account/updated", params: {} },
  ]);
  expect(next.fromClient(line({ method: "initialized" }))).toEqual({ toClient: [], toAgent: [] });
  const resumed = next.fromClient(
    line({ id: 2, method: "thread/resume", params: { threadId: "native-1" } }),
  );
  expect(resumed.toAgent).toEqual([]);
  expect(parsed(resumed.toClient)).toEqual([
    { id: 2, result: { thread: { id: "native-1", status: { type: "active" } }, model: "m" } },
  ]);
  return next;
};

describe("makeCodexHandoffShim", () => {
  it("lets a successor resume the thread and join the turn Codex is still running", () => {
    const next = adopt(runningTurn());
    expect(next.fromAgent(delta("after")).toClient).toEqual([]);
    expect(next.continueInFlightPrompt("native-1")).toBe(true);
    const joined = next.fromClient(
      line({ id: 3, method: "turn/start", params: { threadId: "native-1", input: [] } }),
    );
    expect(joined.toAgent).toEqual([]);
    expect(parsed(joined.toClient)).toEqual([
      { id: 3, result: { turn } },
      JSON.parse(delta("after")),
    ]);
    expect(next.fromAgent(completed()).toClient).toEqual([completed()]);
    // Later requests get ids the agent has not seen and answers keep the client's ids.
    const request = next.fromClient(line({ id: 4, method: "config/read", params: {} }));
    expect(parsed(request.toAgent)).toEqual([{ id: 4, method: "config/read", params: {} }]);
    expect(parsed(next.fromAgent(line({ id: 4, result: { config: {} } })).toClient)).toEqual([
      { id: 4, result: { config: {} } },
    ]);
  });

  it("answers the continuation at once when the turn ended during the swap", () => {
    const next = adopt(runningTurn());
    expect(next.fromAgent(delta("last")).toClient).toEqual([]);
    expect(next.fromAgent(completed()).toClient).toEqual([]);
    expect(next.continueInFlightPrompt("native-1")).toBe(true);
    const joined = next.fromClient(
      line({ id: 7, method: "turn/start", params: { threadId: "native-1" } }),
    );
    expect(joined.toAgent).toEqual([]);
    expect(parsed(joined.toClient)).toEqual([
      { id: 7, result: { turn: { ...turn, status: "completed" } } },
      JSON.parse(delta("last")),
      JSON.parse(completed()),
    ]);
    expect(next.continueInFlightPrompt("native-1")).toBe(false);
  });

  it("interrupts the orphaned turn before another turn reaches Codex", () => {
    const next = adopt(runningTurn());
    const start = line({ id: 3, method: "turn/start", params: { threadId: "native-1" } });
    const interrupt = next.fromClient(start);
    expect(interrupt.toClient).toEqual([]);
    expect(parsed(interrupt.toAgent)).toEqual([
      { id: 4, method: "turn/interrupt", params: { threadId: "native-1", turnId: "turn-1" } },
    ]);
    // What the interrupted turn still asks is declined for the client that will never see it.
    const approval = line({
      id: 90,
      method: "item/commandExecution/requestApproval",
      params: { threadId: "native-1", turnId: "turn-1" },
    });
    expect(parsed(next.fromAgent(approval).toAgent)).toEqual([
      { id: 90, error: { code: -32000, message: "The turn ended when its server was replaced." } },
    ]);
    expect(next.fromAgent(line({ id: 4, result: {} }))).toEqual({ toClient: [], toAgent: [] });
    const ended = next.fromAgent(completed());
    expect(ended.toClient).toEqual([]);
    expect(parsed(ended.toAgent)).toEqual([
      { id: 5, method: "turn/start", params: { threadId: "native-1" } },
    ]);
    expect(
      parsed(next.fromAgent(line({ id: 5, result: { turn: { id: "turn-2" } } })).toClient),
    ).toEqual([{ id: 3, result: { turn: { id: "turn-2" } } }]);
  });

  it("sends a successor's resume to Codex for a thread Codex unloaded before the swap", () => {
    const shim = runningTurn();
    shim.fromClient(line({ id: 4, method: "thread/resume", params: { threadId: "native-2" } }));
    shim.fromAgent(line({ id: 4, result: { thread: { id: "native-2" }, model: "m" } }));
    shim.fromAgent(line({ method: "thread/closed", params: { threadId: "native-2" } }));
    const next = adopt(shim);
    const resumed = next.fromClient(
      line({ id: 3, method: "thread/resume", params: { threadId: "native-2" } }),
    );
    expect(resumed.toClient).toEqual([]);
    expect(parsed(resumed.toAgent)).toEqual([
      { id: 5, method: "thread/resume", params: { threadId: "native-2" } },
    ]);
  });

  it.each(["before", "after"] as const)(
    "sends a resume to Codex for a thread archived %s the swap",
    (when) => {
      // Archiving unloads the thread without `thread/closed`.
      const archive = (shim: ReturnType<typeof makeCodexHandoffShim>) => {
        for (const message of [
          {
            method: "thread/status/changed",
            params: { threadId: "native-2", status: { type: "notLoaded" } },
          },
          { method: "thread/archived", params: { threadId: "native-2" } },
        ]) {
          shim.fromAgent(line(message));
        }
      };
      const shim = runningTurn();
      shim.fromClient(line({ id: 4, method: "thread/resume", params: { threadId: "native-2" } }));
      shim.fromAgent(
        line({
          id: 4,
          result: { thread: { id: "native-2", status: { type: "idle" } }, model: "m" },
        }),
      );
      if (when === "before") archive(shim);
      const next = adopt(shim);
      if (when === "after") archive(next);
      const resume = line({ id: 3, method: "thread/resume", params: { threadId: "native-2" } });
      const resumed = next.fromClient(resume);
      expect(resumed.toClient).toEqual([]);
      expect(parsed(resumed.toAgent)).toEqual([
        { id: 5, method: "thread/resume", params: { threadId: "native-2" } },
      ]);
      // Codex answers for the archived thread itself, which makes the adapter unarchive it.
      const archived = { code: -32600, message: "session native-2 is archived" };
      expect(parsed(next.fromAgent(line({ id: 5, error: archived })).toClient)).toEqual([
        { id: 3, error: archived },
      ]);
    },
  );

  it("drops answers to requests the old server sent", () => {
    const shim = runningTurn();
    shim.fromClient(line({ id: 9, method: "config/read", params: {} }));
    const next = adopt(shim);
    expect(next.fromAgent(line({ id: 4, result: { config: {} } }))).toEqual({
      toClient: [],
      toAgent: [],
    });
  });

  it("holds an app-server only while every running turn is a continued root turn", () => {
    const shim = runningTurn();
    expect(shim.holdBlocker(new Set(["thread:other"]))).toBe("other-thread-running");
    shim.fromAgent(
      line({
        id: 9,
        method: "item/commandExecution/requestApproval",
        params: { threadId: "native-1", turnId: "turn-1" },
      }),
    );
    expect(shim.holdBlocker(CONTINUED)).toBe("agent-request-open");
    shim.fromClient(line({ id: 9, result: { decision: "accept" } }));
    expect(shim.holdBlocker(CONTINUED)).toBeUndefined();
    // A subagent the next server never resumed would run unwatched.
    shim.fromAgent(
      line({
        method: "thread/started",
        params: {
          thread: {
            id: "native-child",
            source: { subAgent: { thread_spawn: { parent_thread_id: "native-1" } } },
          },
        },
      }),
    );
    shim.fromAgent(
      line({ method: "turn/started", params: { threadId: "native-child", turn: { id: "c1" } } }),
    );
    expect(shim.holdBlocker(CONTINUED)).toBe("subagent-running");
    shim.fromAgent(completed("native-child"));
    expect(shim.holdBlocker(CONTINUED)).toBeUndefined();
    shim.fromAgent(completed());
    expect(shim.holdBlocker(CONTINUED)).toBe("idle");
  });

  it("joins an idle thread's continuation to a turn that ends at once and owns its commands", () => {
    const shim = runningTurn();
    shim.fromAgent(command("item/started", "turn-1"));
    shim.fromAgent(completed());
    expect(shim.holdBlocker(new Set())).toBe("other-thread-running");
    const next = adopt(shim);
    expect(next.continueInFlightPrompt("native-1")).toBe(true);
    const joined = next.fromClient(
      line({ id: 3, method: "turn/start", params: { threadId: "native-1", input: [] } }),
    );
    expect(joined.toAgent).toEqual([]);
    const kept = (parsed(joined.toClient)[0] as { readonly result: { readonly turn: Json } }).result
      .turn;
    expect(isKeptIdleTurnId(String(kept.id))).toBe(true);
    expect(parsed(joined.toClient)).toEqual([
      { id: 3, result: { turn: kept } },
      { method: "turn/started", params: { threadId: "native-1", turn: kept } },
      JSON.parse(command("item/started", String(kept.id))),
      {
        method: "turn/completed",
        params: {
          threadId: "native-1",
          turn: { ...kept, status: "completed", completedAt: expect.any(Number) },
        },
      },
    ]);
    // Codex still names the turn that started the command.
    expect(next.fromAgent(output("turn-1")).toClient).toEqual([output(String(kept.id))]);
    expect(next.fromAgent(command("item/completed", "turn-1")).toClient).toEqual([
      command("item/completed", String(kept.id)),
    ]);
    expect(next.holdBlocker(CONTINUED)).toBe("idle");
  });

  it("gives a joined running turn the commands it started before the swap", () => {
    const shim = runningTurn();
    shim.fromAgent(command("item/started", "turn-1"));
    const next = adopt(shim);
    expect(next.fromAgent(output("turn-1")).toClient).toEqual([]);
    expect(next.continueInFlightPrompt("native-1")).toBe(true);
    const joined = next.fromClient(
      line({ id: 3, method: "turn/start", params: { threadId: "native-1" } }),
    );
    expect(joined.toClient).toEqual([
      line({ id: 3, result: { turn } }),
      command("item/started", "turn-1"),
      output("turn-1"),
    ]);
  });

  describe("a command an earlier turn left running beside the joined turn", () => {
    const start = line({ id: 3, method: "turn/start", params: { threadId: "native-1" } });
    const beside = () => {
      const shim = runningTurn();
      shim.fromAgent(command("item/started", "turn-0"));
      const next = adopt(shim);
      expect(next.continueInFlightPrompt("native-1")).toBe(true);
      return next;
    };
    const ended = (status: string) =>
      line({
        method: "turn/completed",
        params: { threadId: "native-1", turn: { ...turn, status } },
      });

    it("becomes background work of the joined turn once that turn completes", () => {
      const next = beside();
      // Not before: a Stop of the joined turn would end the command too.
      expect(next.fromClient(start).toClient).toEqual([line({ id: 3, result: { turn } })]);
      expect(next.fromAgent(completed()).toClient).toEqual([
        command("item/started", "turn-1", "native-1", "call-0"),
        completed(),
      ]);
      expect(next.holdBlocker(CONTINUED)).toBeUndefined();
      expect(next.fromAgent(command("item/completed", "turn-0")).toClient).toEqual([
        command("item/completed", "turn-1", "native-1", "call-0"),
      ]);
      expect(next.holdBlocker(CONTINUED)).toBe("idle");
    });

    it("reports its end after the joined turn when it ends first", () => {
      const next = beside();
      const reported = [
        command("item/started", "turn-1", "native-1", "call-0"),
        completed(),
        command("item/completed", "turn-1", "native-1", "call-0"),
      ];
      expect(next.fromClient(start).toClient).toEqual([line({ id: 3, result: { turn } })]);
      expect(next.fromAgent(command("item/completed", "turn-0")).toClient).toEqual([]);
      expect(next.fromAgent(completed()).toClient).toEqual(reported);

      // The same when both ended before the next server joined.
      const late = beside();
      expect(late.fromAgent(command("item/completed", "turn-0")).toClient).toEqual([]);
      expect(late.fromAgent(completed()).toClient).toEqual([]);
      expect(late.fromClient(start).toClient.slice(1)).toEqual(reported);
    });

    it("waits for the next completed turn when the joined turn is stopped", () => {
      const next = beside();
      next.fromClient(start);
      expect(next.fromAgent(ended("interrupted")).toClient).toEqual([ended("interrupted")]);
      expect(next.holdBlocker(CONTINUED)).toBeUndefined();
      expect(next.fromAgent(completed()).toClient).toEqual([
        command("item/started", "turn-1", "native-1", "call-0"),
        completed(),
      ]);
    });
  });

  it("forgets the commands a stopped turn or a terminated terminal ended", () => {
    const shim = runningTurn();
    shim.fromAgent(command("item/started", "turn-1"));
    shim.fromAgent(
      line({
        method: "turn/completed",
        params: { threadId: "native-1", turn: { ...turn, status: "interrupted" } },
      }),
    );
    expect(shim.holdBlocker(CONTINUED)).toBe("idle");
    shim.fromAgent(command("item/started", "turn-0"));
    expect(shim.holdBlocker(CONTINUED)).toBeUndefined();
    shim.fromClient(
      line({
        id: 8,
        method: "thread/backgroundTerminals/terminate",
        params: { threadId: "native-1", processId: "42" },
      }),
    );
    shim.fromAgent(line({ id: 4, result: { terminated: true } }));
    expect(shim.holdBlocker(CONTINUED)).toBe("idle");
  });

  it("holds an idle app-server only for running commands of continued root threads", () => {
    const shim = runningTurn();
    shim.fromAgent(completed());
    shim.fromAgent(command("item/started", "turn-1"));
    expect(shim.holdBlocker(CONTINUED)).toBeUndefined();
    // Unloading a thread ends its terminals.
    shim.fromAgent(line({ method: "thread/closed", params: { threadId: "native-1" } }));
    expect(shim.holdBlocker(CONTINUED)).toBe("idle");
    shim.fromAgent(
      line({
        method: "thread/started",
        params: {
          thread: {
            id: "native-child",
            source: { subAgent: { thread_spawn: { parent_thread_id: "native-1" } } },
          },
        },
      }),
    );
    shim.fromAgent(command("item/started", "c1", "native-child"));
    expect(shim.holdBlocker(CONTINUED)).toBe("subagent-running");
  });
});

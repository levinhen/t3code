import { describe, expect, it } from "vite-plus/test";

import {
  claudeHandoffCompatible,
  type ClaudeHandoffSnapshot,
  makeClaudeHandoffShim,
  refuseClaudeControl,
} from "./claudeHandoffShim.ts";

const line = (message: Record<string, unknown>) => JSON.stringify(message);
const parsed = (lines: ReadonlyArray<string>) => lines.map((text) => JSON.parse(text) as unknown);

const SESSION = "11111111-1111-4111-8111-111111111111";
const PROMPT_UUID = "22222222-2222-4222-8222-222222222222";
const BASE_ARGS = [
  "/path/to/claude-mock-cli.ts",
  "--output-format",
  "stream-json",
  "--input-format",
  "stream-json",
  "--model",
  "claude-haiku-4-5-20251001",
  "--permission-mode",
  "bypassPermissions",
  "--allow-dangerously-skip-permissions",
  "--tools=default",
  "--session-id",
  SESSION,
];
const RESUME_ARGS = [
  "/path/to/claude-mock-cli.ts",
  "--output-format",
  "stream-json",
  "--input-format",
  "stream-json",
  "--model",
  "claude-haiku-4-5-20251001",
  "--permission-mode",
  "bypassPermissions",
  "--allow-dangerously-skip-permissions",
  "--tools=default",
  "--resume",
  SESSION,
];
const LAUNCH = { command: process.execPath, args: BASE_ARGS, cwd: "/tmp/project" };
const RESUME_LAUNCH = { command: process.execPath, args: RESUME_ARGS, cwd: "/tmp/project" };

const initFrame = line({
  type: "system",
  subtype: "init",
  session_id: SESSION,
  claude_code_version: "2.1.332",
  permissionMode: "bypassPermissions",
  user_message_uuids: [PROMPT_UUID],
});
const assistantFrame = (text: string) =>
  line({
    type: "assistant",
    session_id: SESSION,
    parent_tool_use_id: null,
    message: { id: "msg-1", role: "assistant", content: [{ type: "text", text }] },
  });
const resultFrame = (
  promptUuid: string | undefined = PROMPT_UUID,
  extra: Record<string, unknown> = {},
) =>
  line({
    type: "result",
    subtype: "success",
    is_error: false,
    num_turns: 1,
    result: "done",
    session_id: SESSION,
    origin: { kind: "human" },
    ...(promptUuid === undefined ? {} : { user_message_uuids: [promptUuid] }),
    ...extra,
  });

const runningTurn = () => {
  const shim = makeClaudeHandoffShim({ sessionKey: SESSION, launch: LAUNCH });
  shim.fromClient(
    line({ type: "control_request", request_id: "init-1", request: { subtype: "initialize" } }),
  );
  shim.fromAgent(
    line({
      type: "control_response",
      response: { subtype: "success", request_id: "init-1", response: {} },
    }),
  );
  shim.fromClient(
    line({
      type: "user",
      parent_tool_use_id: null,
      uuid: PROMPT_UUID,
      message: { role: "user", content: [{ type: "text", text: "work" }] },
    }),
  );
  expect(shim.fromAgent(initFrame).toClient).toEqual([initFrame]);
  expect(shim.fromAgent(assistantFrame("before")).toClient).toEqual([assistantFrame("before")]);
  return shim;
};

const adopt = (shim: ReturnType<typeof makeClaudeHandoffShim>) => {
  expect(shim.holdBlocker()).toBeUndefined();
  const snapshot = JSON.parse(JSON.stringify(shim.snapshot())) as ClaudeHandoffSnapshot;
  expect(claudeHandoffCompatible(snapshot, RESUME_LAUNCH)).toBe(true);
  return makeClaudeHandoffShim({
    sessionKey: SESSION,
    launch: RESUME_LAUNCH,
    adopted: snapshot,
  });
};

describe("makeClaudeHandoffShim", () => {
  it("forwards repeated initialize/mcp_set_servers and joins the running turn with its prompt uuid", () => {
    const next = adopt(runningTurn());
    // Output arriving before the continuation joins waits in the queue.
    expect(next.fromAgent(assistantFrame("after")).toClient).toEqual([]);

    // Repeated initialize and mcp_set_servers reach the CLI and their control_responses pass through.
    const initReq = line({
      type: "control_request",
      request_id: "init-2",
      request: { subtype: "initialize" },
    });
    expect(next.fromClient(initReq)).toEqual({ toClient: [], toAgent: [initReq] });
    const initRes = line({
      type: "control_response",
      response: { subtype: "success", request_id: "init-2", response: { hooks_applied: true } },
    });
    expect(next.fromAgent(initRes)).toEqual({ toClient: [initRes], toAgent: [] });

    const mcpReq = line({
      type: "control_request",
      request_id: "mcp-2",
      request: { subtype: "mcp_set_servers", servers: {} },
    });
    expect(next.fromClient(mcpReq)).toEqual({ toClient: [], toAgent: [mcpReq] });
    const mcpRes = line({
      type: "control_response",
      response: { subtype: "success", request_id: "mcp-2", response: { errors: {} } },
    });
    expect(next.fromAgent(mcpRes)).toEqual({ toClient: [mcpRes], toAgent: [] });

    expect(next.inFlightPromptUuid?.(SESSION)).toBe(PROMPT_UUID);
    expect(next.continueInFlightPrompt(SESSION)).toBe(true);
    const joined = next.fromClient(
      line({
        type: "user",
        parent_tool_use_id: null,
        uuid: "33333333-3333-4333-8333-333333333333",
        message: { role: "user", content: [{ type: "text", text: "Continue" }] },
      }),
    );
    expect(joined.toAgent).toEqual([]);
    expect(joined.toClient).toEqual([initFrame, assistantFrame("after")]);

    const res = resultFrame();
    expect(next.fromAgent(res)).toEqual({ toClient: [res], toAgent: [] });
    expect(next.holdBlocker()).toBe("idle");
  });

  it("replays the completed result at once when the turn ended during the swap", () => {
    const next = adopt(runningTurn());
    const last = assistantFrame("last");
    const res = resultFrame();
    expect(next.fromAgent(last).toClient).toEqual([]);
    expect(next.fromAgent(res).toClient).toEqual([]);

    expect(next.inFlightPromptUuid?.(SESSION)).toBe(PROMPT_UUID);
    expect(next.continueInFlightPrompt(SESSION)).toBe(true);
    const joined = next.fromClient(
      line({
        type: "user",
        parent_tool_use_id: null,
        uuid: "33333333-3333-4333-8333-333333333333",
        message: { role: "user", content: [{ type: "text", text: "Continue" }] },
      }),
    );
    expect(joined.toAgent).toEqual([]);
    expect(joined.toClient).toEqual([initFrame, last, res]);
    expect(next.continueInFlightPrompt(SESSION)).toBe(false);
    expect(next.holdBlocker()).toBe("idle");
  });

  it("interrupts an orphaned turn and declines its requests before forwarding a new prompt", () => {
    const next = adopt(runningTurn());
    const queuedAsk = line({
      type: "control_request",
      request_id: "ask-1",
      request: { subtype: "can_use_tool", tool_name: "Bash" },
    });
    expect(next.fromAgent(queuedAsk)).toEqual({ toClient: [], toAgent: [] });

    const newPrompt = line({
      type: "user",
      parent_tool_use_id: null,
      uuid: "44444444-4444-4444-8444-444444444444",
      message: { role: "user", content: [{ type: "text", text: "new task" }] },
    });
    const interrupted = next.fromClient(newPrompt);
    expect(interrupted.toClient).toEqual([]);
    expect(parsed(interrupted.toAgent)).toEqual([
      {
        type: "control_response",
        response: {
          subtype: "error",
          request_id: "ask-1",
          error: "The turn ended when its server was replaced.",
        },
      },
      {
        type: "control_request",
        request_id: "t3-handoff-1",
        request: { subtype: "interrupt" },
      },
    ]);

    // Late control_request from the interrupted turn is declined too; interrupt answer is dropped.
    const lateAsk = line({
      type: "control_request",
      request_id: "ask-2",
      request: { subtype: "hook_callback", callback_id: "hook_0" },
    });
    expect(parsed(next.fromAgent(lateAsk).toAgent)).toEqual([
      {
        type: "control_response",
        response: {
          subtype: "error",
          request_id: "ask-2",
          error: "The turn ended when its server was replaced.",
        },
      },
    ]);
    expect(
      next.fromAgent(
        line({
          type: "control_response",
          response: { subtype: "success", request_id: "t3-handoff-1", response: {} },
        }),
      ),
    ).toEqual({ toClient: [], toAgent: [] });

    // Once the interrupted turn's result lands, the new prompt reaches the CLI.
    const ended = next.fromAgent(resultFrame());
    expect(ended.toClient).toEqual([]);
    expect(ended.toAgent).toEqual([newPrompt]);
  });

  it("drops control responses to requests the old server sent", () => {
    const shim = runningTurn();
    shim.fromClient(
      line({
        type: "control_request",
        request_id: "old-req",
        request: { subtype: "rename_session", title: "old" },
      }),
    );
    // An in-flight server control request blocks holding until it settles; simulate snapshot directly.
    expect(shim.holdBlocker()).toBe("server-request-open");
    const snapshot = JSON.parse(JSON.stringify(shim.snapshot())) as ClaudeHandoffSnapshot;
    const next = makeClaudeHandoffShim({
      sessionKey: SESSION,
      launch: RESUME_LAUNCH,
      adopted: snapshot,
    });
    expect(
      next.fromAgent(
        line({
          type: "control_response",
          response: { subtype: "success", request_id: "old-req", response: {} },
        }),
      ),
    ).toEqual({ toClient: [], toAgent: [] });
  });

  it("enforces hold guards for approvals, hooks, steers, SDK MCP servers, and task-notification results", () => {
    // Before initialize completes: not held.
    const fresh = makeClaudeHandoffShim({ sessionKey: SESSION, launch: LAUNCH });
    fresh.fromClient(
      line({ type: "control_request", request_id: "i1", request: { subtype: "initialize" } }),
    );
    fresh.fromClient(line({ type: "user", parent_tool_use_id: null, uuid: PROMPT_UUID }));
    expect(fresh.holdBlocker()).toBe("starting");
    fresh.fromAgent(
      line({ type: "control_response", response: { subtype: "success", request_id: "i1" } }),
    );
    expect(fresh.holdBlocker()).toBeUndefined();

    // Pending can_use_tool blocks hold until answered; pending hook_callback blocks until cancelled.
    fresh.fromAgent(
      line({ type: "control_request", request_id: "perm-1", request: { subtype: "can_use_tool" } }),
    );
    expect(fresh.holdBlocker()).toBe("agent-request-open");
    fresh.fromClient(
      line({ type: "control_response", response: { subtype: "success", request_id: "perm-1" } }),
    );
    expect(fresh.holdBlocker()).toBeUndefined();

    fresh.fromAgent(
      line({
        type: "control_request",
        request_id: "hook-1",
        request: { subtype: "hook_callback" },
      }),
    );
    expect(fresh.holdBlocker()).toBe("agent-request-open");
    fresh.fromAgent(line({ type: "control_cancel_request", request_id: "hook-1" }));
    expect(fresh.holdBlocker()).toBeUndefined();

    // Empty task-notification result and foreign-uuid result do not clear the running prompt.
    fresh.fromAgent(
      line({
        type: "result",
        subtype: "success",
        is_error: false,
        num_turns: 0,
        result: "",
        origin: { kind: "task-notification" },
      }),
    );
    expect(fresh.holdBlocker()).toBeUndefined();
    fresh.fromAgent(resultFrame("99999999-9999-4999-8999-999999999999"));
    expect(fresh.holdBlocker()).toBeUndefined();

    // A queued steer blocks the hold.
    fresh.fromClient(
      line({
        type: "user",
        parent_tool_use_id: null,
        uuid: "55555555-5555-4555-8555-555555555555",
      }),
    );
    expect(fresh.holdBlocker()).toBe("prompts-queued");

    // In-process SDK MCP servers block the hold.
    const withSdkMcp = makeClaudeHandoffShim({ sessionKey: SESSION, launch: LAUNCH });
    withSdkMcp.fromClient(
      line({
        type: "control_request",
        request_id: "i2",
        request: { subtype: "initialize", sdkMcpServers: ["local-in-proc"] },
      }),
    );
    withSdkMcp.fromAgent(
      line({ type: "control_response", response: { subtype: "success", request_id: "i2" } }),
    );
    withSdkMcp.fromClient(line({ type: "user", parent_tool_use_id: null, uuid: PROMPT_UUID }));
    expect(withSdkMcp.holdBlocker()).toBe("sdk-mcp-servers");
  });

  it("checks Claude launch compatibility beyond --session-id vs --resume", () => {
    const snapshot = runningTurn().snapshot();
    expect(claudeHandoffCompatible(snapshot, RESUME_LAUNCH)).toBe(true);
    expect(
      claudeHandoffCompatible(snapshot, {
        ...RESUME_LAUNCH,
        args: [...RESUME_ARGS, "--fork-session"],
      }),
    ).toBe(false);
    expect(
      claudeHandoffCompatible(snapshot, {
        ...RESUME_LAUNCH,
        args: [...RESUME_ARGS, "--resume-session-at", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"],
      }),
    ).toBe(false);
    expect(
      claudeHandoffCompatible(snapshot, {
        ...RESUME_LAUNCH,
        args: RESUME_ARGS.map((arg) =>
          arg === "claude-haiku-4-5-20251001" ? "claude-sonnet-4-5-20250929" : arg,
        ),
      }),
    ).toBe(false);
    expect(
      claudeHandoffCompatible(snapshot, {
        ...RESUME_LAUNCH,
        args: RESUME_ARGS.map((arg) => (arg === "bypassPermissions" ? "default" : arg)),
      }),
    ).toBe(false);
    expect(
      claudeHandoffCompatible(snapshot, {
        ...RESUME_LAUNCH,
        args: ["/other/cli.js", ...RESUME_ARGS.slice(1)],
      }),
    ).toBe(false);
  });

  it("refuses late control requests from the old server after hold", () => {
    const refused = refuseClaudeControl(
      line({ type: "control_request", request_id: "late-1", request: { subtype: "interrupt" } }),
    );
    expect(parsed(refused)).toEqual([
      {
        type: "control_response",
        response: {
          subtype: "error",
          request_id: "late-1",
          error: "The turn ended when its server was replaced.",
        },
      },
    ]);
    expect(refuseClaudeControl(line({ type: "user", uuid: PROMPT_UUID }))).toEqual([]);
  });

  describe("an idle CLI running background shells", () => {
    const CONTINUATION_UUID = "66666666-6666-4666-8666-666666666666";
    const roster = (tasks: ReadonlyArray<Record<string, unknown>>) =>
      line({ type: "system", subtype: "background_tasks_changed", tasks, session_id: SESSION });
    const shellRoster = roster([
      { task_id: "shell-1", task_type: "local_bash", description: "Deploy" },
    ]);
    const continuation = line({
      type: "user",
      parent_tool_use_id: null,
      uuid: CONTINUATION_UUID,
      message: { role: "user", content: [{ type: "text", text: "Background work was cancelled" }] },
    });
    const idleWithShell = () => {
      const shim = runningTurn();
      shim.fromAgent(shellRoster);
      shim.fromAgent(resultFrame());
      return shim;
    };

    it("is held only while no turn runs and every task is a shell", () => {
      const shim = idleWithShell();
      expect(shim.holdBlocker()).toBeUndefined();

      // A turn the CLI starts by itself (a wake) is not held.
      shim.fromAgent(initFrame);
      expect(shim.holdBlocker()).toBe("own-turn-running");
      shim.fromAgent(resultFrame(undefined, { origin: { kind: "task-notification" } }));
      expect(shim.holdBlocker()).toBeUndefined();

      // A background subagent's frames could not be placed by the next server.
      shim.fromAgent(
        roster([
          { task_id: "shell-1", task_type: "local_bash" },
          { task_id: "agent-1", task_type: "local_agent" },
        ]),
      );
      expect(shim.holdBlocker()).toBe("background-task-unplaced");

      // Nothing left in the background: an idle CLI has nothing to keep.
      shim.fromAgent(roster([]));
      expect(shim.holdBlocker()).toBe("idle");
    });

    it("answers a joined continuation at once and replays the roster before queued output", () => {
      const next = adopt(idleWithShell());
      const progress = line({
        type: "system",
        subtype: "task_progress",
        task_id: "shell-1",
        description: "still deploying",
        session_id: SESSION,
      });
      expect(next.fromAgent(progress).toClient).toEqual([]);

      expect(next.inFlightPromptUuid?.(SESSION)).toBeUndefined();
      expect(next.continueInFlightPrompt(SESSION)).toBe(true);
      const joined = next.fromClient(continuation);
      expect(joined.toAgent).toEqual([]);
      const [replayedRoster, answer, queued, ...rest] = joined.toClient;
      expect(rest).toEqual([]);
      expect(replayedRoster).toBe(shellRoster);
      expect(JSON.parse(answer!)).toMatchObject({
        type: "result",
        subtype: "success",
        is_error: false,
        num_turns: 0,
        result: "",
        session_id: SESSION,
        origin: { kind: "human" },
        user_message_uuids: [CONTINUATION_UUID],
      });
      expect(queued).toBe(progress);

      // Later output passes straight through, and the CLI is idle with its shell again.
      expect(next.fromAgent(progress).toClient).toEqual([progress]);
      expect(next.holdBlocker()).toBeUndefined();
    });

    it("forwards a prompt that did not join, after what the CLI sent meanwhile", () => {
      const next = adopt(idleWithShell());
      const notification = line({
        type: "system",
        subtype: "task_notification",
        task_id: "shell-1",
        status: "completed",
        session_id: SESSION,
      });
      expect(next.fromAgent(notification).toClient).toEqual([]);

      const forwarded = next.fromClient(continuation);
      expect(forwarded.toAgent).toEqual([continuation]);
      expect(forwarded.toClient).toEqual([shellRoster, notification]);
      expect(next.holdBlocker()).toBeUndefined();
    });
  });
});

#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalDate:off - a standalone mock process.
/**
 * Minimal Claude Code CLI (`--version` + stream-json control protocol) for hot-swap tests.
 * Env: CLAUDE_MOCK_WAIT_FOR_SIGUSR2, CLAUDE_MOCK_REQUEST_LOG, CLAUDE_MOCK_PID_PATH, CLAUDE_MOCK_ECHO_MODE,
 * CLAUDE_MOCK_CALL_STOP_HOOK=1, CLAUDE_MOCK_BACKGROUND_SHELL=1 (a shell that ends on SIGUSR2),
 * CLAUDE_MOCK_BACKGROUND_SUBAGENT=1 (an Agent run in the background that ends on SIGUSR2).
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeReadline from "node:readline";

const args = process.argv.slice(2);
if (args.includes("--version")) {
  process.stdout.write("2.1.332 (Claude Code)\n");
  process.exit(0);
}

const flagValue = (flag: string): string | undefined => {
  const prefix = `${flag}=`;
  for (let index = 0; index < args.length; index++) {
    const entry = args[index]!;
    if (entry === flag) return args[index + 1];
    if (entry.startsWith(prefix)) return entry.slice(prefix.length);
  }
  return undefined;
};

const waitsForSignal = process.env.CLAUDE_MOCK_WAIT_FOR_SIGUSR2 === "1";
const requestLog = process.env.CLAUDE_MOCK_REQUEST_LOG;
const pidPath = process.env.CLAUDE_MOCK_PID_PATH;
const echoMode = (process.env.CLAUDE_MOCK_ECHO_MODE ?? "early") as "early" | "result_only" | "none";
const callStopHook = process.env.CLAUDE_MOCK_CALL_STOP_HOOK === "1";
const backgroundShell = process.env.CLAUDE_MOCK_BACKGROUND_SHELL === "1";
const backgroundSubagent = process.env.CLAUDE_MOCK_BACKGROUND_SUBAGENT === "1";
const SHELL_TASK_ID = "mockshell1";
const AGENT_TASK_ID = "a0mockagent0001";
const AGENT_TOOL_USE_ID = "toolu_mock_agent_1";

// A child the CLI cannot work without, such as the ssh of a CLI that runs elsewhere.
if (process.env.CLAUDE_MOCK_HELPER === "1") {
  const helper = NodeChildProcess.spawn(
    process.execPath,
    ["-e", "process.stdin.resume().on('end', () => process.exit())"],
    { stdio: ["pipe", "ignore", "ignore"] },
  );
  helper.once("exit", () => process.exit(1));
}

const sessionId = flagValue("--resume") ?? flagValue("--session-id") ?? NodeCrypto.randomUUID();
const model = flagValue("--model") ?? "claude-haiku-4-5-20251001";
const permissionMode = flagValue("--permission-mode") ?? "default";

let releases = 0;
const releaseWaiters: Array<() => void> = [];
process.on("SIGUSR2", () => {
  const waiter = releaseWaiters.shift();
  if (waiter === undefined) releases += 1;
  else waiter();
});
const released = () =>
  new Promise<void>((resolve) => {
    if (releases > 0) {
      releases -= 1;
      resolve();
    } else releaseWaiters.push(resolve);
  });

const write = (message: unknown) => process.stdout.write(`${JSON.stringify(message)}\n`);
const logRequest = (entry: Record<string, unknown>) => {
  if (requestLog === undefined) return;
  NodeFS.appendFileSync(requestLog, `${JSON.stringify({ pid: process.pid, ...entry })}\n`);
};

let sentInit = false;
let shellStarted = false;
let subagentStarted = false;
let subagentRunning = false;
let stopHookCallbackId: string | undefined;
let runningTurn: { interrupted: boolean } | undefined;
const pendingHookAnswers = new Map<string, () => void>();

const invokeStopHook = () => {
  if (!callStopHook || stopHookCallbackId === undefined) return Promise.resolve();
  const requestId = `mock-hook-${NodeCrypto.randomUUID()}`;
  return new Promise<void>((resolve) => {
    pendingHookAnswers.set(requestId, resolve);
    write({
      type: "control_request",
      request_id: requestId,
      request: {
        subtype: "hook_callback",
        callback_id: stopHookCallbackId,
        input: { hook_event_name: "Stop", session_id: sessionId },
      },
    });
  });
};

const emitTextChunk = (messageId: string, text: string, promptUuid?: string) => {
  const echo =
    echoMode === "early" && promptUuid !== undefined
      ? { user_message_uuid: promptUuid, user_message_uuids: [promptUuid] }
      : {};
  write({
    type: "stream_event",
    session_id: sessionId,
    uuid: NodeCrypto.randomUUID(),
    parent_tool_use_id: null,
    ...echo,
    event: {
      type: "message_start",
      message: {
        id: messageId,
        type: "message",
        role: "assistant",
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 1 },
      },
    },
  });
  write({
    type: "stream_event",
    session_id: sessionId,
    uuid: NodeCrypto.randomUUID(),
    parent_tool_use_id: null,
    event: {
      type: "content_block_start",
      index: 0,
      content_block: { type: "text", text: "" },
    },
  });
  write({
    type: "stream_event",
    session_id: sessionId,
    uuid: NodeCrypto.randomUUID(),
    parent_tool_use_id: null,
    event: {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text },
    },
  });
  write({
    type: "assistant",
    session_id: sessionId,
    uuid: NodeCrypto.randomUUID(),
    parent_tool_use_id: null,
    ...echo,
    message: {
      id: messageId,
      type: "message",
      role: "assistant",
      model,
      content: [{ type: "text", text }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 5 },
    },
  });
  write({
    type: "stream_event",
    session_id: sessionId,
    uuid: NodeCrypto.randomUUID(),
    parent_tool_use_id: null,
    event: { type: "content_block_stop", index: 0 },
  });
  write({
    type: "stream_event",
    session_id: sessionId,
    uuid: NodeCrypto.randomUUID(),
    parent_tool_use_id: null,
    event: {
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 5 },
    },
  });
  write({
    type: "stream_event",
    session_id: sessionId,
    uuid: NodeCrypto.randomUUID(),
    parent_tool_use_id: null,
    event: { type: "message_stop" },
  });
};

const writeInit = (promptUuid: string | undefined) =>
  write({
    type: "system",
    subtype: "init",
    session_id: sessionId,
    uuid: NodeCrypto.randomUUID(),
    cwd: process.cwd(),
    tools: ["Bash", "Read"],
    mcp_servers: [],
    model,
    permissionMode,
    apiKeySource: "ANTHROPIC_API_KEY",
    claude_code_version: "2.1.332",
    slash_commands: [],
    output_style: "default",
    ...(echoMode === "early" && promptUuid !== undefined
      ? { user_message_uuids: [promptUuid] }
      : {}),
  });

const writeRoster = (tasks: ReadonlyArray<Record<string, unknown>>) =>
  write({
    type: "system",
    subtype: "background_tasks_changed",
    tasks,
    uuid: NodeCrypto.randomUUID(),
    session_id: sessionId,
  });

/** Like Claude Code: the shell's end empties the roster, notifies, and wakes the idle CLI. */
const finishShellOnSignal = async () => {
  await released();
  writeRoster([]);
  write({
    type: "system",
    subtype: "task_notification",
    task_id: SHELL_TASK_ID,
    status: "completed",
    output_file: `/tmp/${SHELL_TASK_ID}.output`,
    summary: 'Background command "Mock shell" completed (exit code 0)',
    uuid: NodeCrypto.randomUUID(),
    session_id: sessionId,
  });
  writeInit(undefined);
  emitTextChunk(`msg_${NodeCrypto.randomUUID()}`, "shell done");
  write({
    type: "result",
    subtype: "success",
    is_error: false,
    duration_ms: 10,
    duration_api_ms: 5,
    num_turns: 1,
    result: "shell done",
    stop_reason: "end_turn",
    session_id: sessionId,
    total_cost_usd: 0,
    usage: { input_tokens: 10, output_tokens: 10 },
    modelUsage: {},
    permission_denials: [],
    uuid: NodeCrypto.randomUUID(),
    origin: { kind: "task-notification" },
  });
};

/** A frame the background subagent streams; the parent tool use places it. */
const emitSubagentText = (text: string) =>
  write({
    type: "assistant",
    session_id: sessionId,
    uuid: NodeCrypto.randomUUID(),
    parent_tool_use_id: AGENT_TOOL_USE_ID,
    message: {
      id: `msg_${NodeCrypto.randomUUID()}`,
      type: "message",
      role: "assistant",
      model,
      content: [{ type: "text", text }],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 5 },
    },
  });

/** Like Claude Code's Agent tool with run_in_background: the launch answers at once. */
const startSubagent = () => {
  write({
    type: "assistant",
    session_id: sessionId,
    uuid: NodeCrypto.randomUUID(),
    parent_tool_use_id: null,
    message: {
      id: `msg_${NodeCrypto.randomUUID()}`,
      type: "message",
      role: "assistant",
      model,
      content: [
        {
          type: "tool_use",
          id: AGENT_TOOL_USE_ID,
          name: "Agent",
          input: {
            description: "Mock subagent",
            prompt: "Do the mock work.",
            subagent_type: "general-purpose",
            run_in_background: true,
          },
        },
      ],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 5 },
    },
  });
  writeRoster([{ task_id: AGENT_TASK_ID, task_type: "local_agent", description: "Mock subagent" }]);
  write({
    type: "system",
    subtype: "task_started",
    task_id: AGENT_TASK_ID,
    tool_use_id: AGENT_TOOL_USE_ID,
    description: "Mock subagent",
    subagent_type: "general-purpose",
    is_backgrounded: true,
    spawn_depth: 1,
    task_type: "local_agent",
    prompt: "Do the mock work.",
    uuid: NodeCrypto.randomUUID(),
    session_id: sessionId,
  });
  write({
    type: "user",
    session_id: sessionId,
    uuid: NodeCrypto.randomUUID(),
    parent_tool_use_id: null,
    message: {
      role: "user",
      content: [
        {
          tool_use_id: AGENT_TOOL_USE_ID,
          type: "tool_result",
          content: [
            {
              type: "text",
              text: `Async agent launched successfully.\nagentId: ${AGENT_TASK_ID}\nThe agent is working in the background.`,
            },
          ],
        },
      ],
    },
  });
};

/** The subagent reports one step, then finishes on SIGUSR2 and wakes the idle CLI. */
const runSubagent = async () => {
  emitSubagentText("sub step 1");
  await released();
  emitSubagentText("sub step 2");
  writeRoster([]);
  write({
    type: "system",
    subtype: "task_notification",
    task_id: AGENT_TASK_ID,
    tool_use_id: AGENT_TOOL_USE_ID,
    status: "completed",
    output_file: `/tmp/${AGENT_TASK_ID}.output`,
    summary: "sub final report",
    uuid: NodeCrypto.randomUUID(),
    session_id: sessionId,
  });
  writeInit(undefined);
  emitTextChunk(`msg_${NodeCrypto.randomUUID()}`, "subagent done");
  write({
    type: "result",
    subtype: "success",
    is_error: false,
    duration_ms: 10,
    duration_api_ms: 5,
    num_turns: 1,
    result: "subagent done",
    stop_reason: "end_turn",
    session_id: sessionId,
    total_cost_usd: 0,
    usage: { input_tokens: 10, output_tokens: 10 },
    modelUsage: {},
    permission_denials: [],
    uuid: NodeCrypto.randomUUID(),
    origin: { kind: "task-notification" },
  });
};

const playTurn = async (promptUuid: string | undefined) => {
  const turn = { interrupted: false };
  runningTurn = turn;
  if (echoMode !== "none" && promptUuid !== undefined) {
    write({ type: "command_lifecycle", command_uuid: promptUuid, state: "queued" });
    write({ type: "command_lifecycle", command_uuid: promptUuid, state: "started" });
  }
  if (!sentInit) {
    sentInit = true;
    writeInit(promptUuid);
  }
  if (backgroundShell && !shellStarted) {
    shellStarted = true;
    writeRoster([{ task_id: SHELL_TASK_ID, task_type: "local_bash", description: "Mock shell" }]);
    write({
      type: "system",
      subtype: "task_started",
      task_id: SHELL_TASK_ID,
      description: "Mock shell",
      is_backgrounded: true,
      task_type: "local_bash",
      uuid: NodeCrypto.randomUUID(),
      session_id: sessionId,
    });
    void finishShellOnSignal();
  }
  if (backgroundSubagent && !subagentStarted) {
    subagentStarted = true;
    startSubagent();
  }
  let body = "";
  if (waitsForSignal) {
    body += "before release. ";
    emitTextChunk(`msg_${NodeCrypto.randomUUID()}`, "before release. ", promptUuid);
    if (pidPath !== undefined) NodeFS.appendFileSync(pidPath, `${process.pid}\n`);
    await released();
  }
  if (!turn.interrupted) {
    const tail = waitsForSignal ? "after release. " : "hello from mock claude";
    body += tail;
    emitTextChunk(`msg_${NodeCrypto.randomUUID()}`, tail);
    await invokeStopHook();
  }
  if (echoMode !== "none" && promptUuid !== undefined) {
    write({ type: "command_lifecycle", command_uuid: promptUuid, state: "completed" });
  }
  runningTurn = undefined;
  write({
    type: "result",
    subtype: "success",
    is_error: false,
    duration_ms: 10,
    duration_api_ms: 5,
    num_turns: 1,
    result: body,
    stop_reason: turn.interrupted ? "aborted_tools" : "end_turn",
    ...(turn.interrupted ? { terminal_reason: "aborted_tools" } : {}),
    session_id: sessionId,
    total_cost_usd: 0,
    usage: { input_tokens: 10, output_tokens: 10 },
    modelUsage: {},
    permission_denials: [],
    uuid: NodeCrypto.randomUUID(),
    origin: { kind: "human" },
    ...(echoMode !== "none" && promptUuid !== undefined
      ? { user_message_uuids: [promptUuid] }
      : {}),
  });
  if (subagentStarted && !subagentRunning) {
    subagentRunning = true;
    void runSubagent();
  }
};

const extractStopHook = (hooks: unknown): string | undefined => {
  if (hooks === null || typeof hooks !== "object") return undefined;
  const stop = (hooks as Record<string, unknown>).Stop;
  if (!Array.isArray(stop)) return undefined;
  for (const matcher of stop) {
    const ids =
      matcher !== null && typeof matcher === "object"
        ? (matcher as { readonly hookCallbackIds?: unknown }).hookCallbackIds
        : undefined;
    if (Array.isArray(ids) && typeof ids[0] === "string") return ids[0];
  }
  return undefined;
};

const handleControlRequest = (requestId: string, request: Record<string, unknown>) => {
  const subtype = typeof request.subtype === "string" ? request.subtype : "";
  logRequest({ method: subtype });
  switch (subtype) {
    case "initialize": {
      stopHookCallbackId = extractStopHook(request.hooks);
      write({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: requestId,
          response: {
            commands: [],
            output_style: "default",
            available_output_styles: ["default"],
            models: [
              {
                value: model,
                displayName: "Claude Mock",
                description: "Mock Claude model",
              },
            ],
            account: {
              apiKeySource: "ANTHROPIC_API_KEY",
              apiProvider: "firstParty",
            },
            hooks_applied: true,
          },
        },
      });
      return;
    }
    case "mcp_set_servers":
      write({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: requestId,
          response: { added: [], removed: [], errors: {} },
        },
      });
      return;
    case "interrupt":
      if (runningTurn !== undefined) {
        runningTurn.interrupted = true;
        const waiter = releaseWaiters.shift();
        waiter?.();
      }
      write({
        type: "control_response",
        response: { subtype: "success", request_id: requestId, response: {} },
      });
      return;
    case "mcp_status":
      write({
        type: "control_response",
        response: { subtype: "success", request_id: requestId, response: { mcpServers: [] } },
      });
      return;
    case "get_settings":
      write({
        type: "control_response",
        response: { subtype: "success", request_id: requestId, response: { applied: {} } },
      });
      return;
    case "get_usage":
      write({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: requestId,
          response: { rate_limits_available: false },
        },
      });
      return;
    default:
      write({
        type: "control_response",
        response: { subtype: "success", request_id: requestId, response: {} },
      });
  }
};

const input = NodeReadline.createInterface({ input: process.stdin });
input.on("line", (line) => {
  let message: Record<string, unknown>;
  try {
    message = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return;
  }
  if (
    message.type === "control_request" &&
    typeof message.request_id === "string" &&
    message.request !== null &&
    typeof message.request === "object"
  ) {
    handleControlRequest(message.request_id, message.request as Record<string, unknown>);
    return;
  }
  if (message.type === "control_response") {
    const response =
      message.response !== null && typeof message.response === "object"
        ? (message.response as Record<string, unknown>)
        : undefined;
    const requestId = typeof response?.request_id === "string" ? response.request_id : undefined;
    if (requestId !== undefined) {
      const resolve = pendingHookAnswers.get(requestId);
      pendingHookAnswers.delete(requestId);
      resolve?.();
    }
    return;
  }
  if (message.type === "user" && message.parent_tool_use_id == null) {
    const promptUuid = typeof message.uuid === "string" ? message.uuid : undefined;
    logRequest({ method: "user", ...(promptUuid === undefined ? {} : { uuid: promptUuid }) });
    void playTurn(promptUuid);
  }
});
input.on("close", () => process.exit(0));

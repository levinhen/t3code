#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalDate:off - a standalone mock process.
/**
 * A minimal Codex CLI: `--version`, and an `app-server` answering T3's probe and adapter that plays
 * one turn per `turn/start`. Env: CODEX_MOCK_WAIT_FOR_SIGUSR2=1 holds each turn mid-way until
 * SIGUSR2; CODEX_MOCK_REQUEST_LOG and CODEX_MOCK_PID_PATH name files to append frames and pids to.
 * A turn whose prompt is `background` leaves a command running after it ends, until SIGUSR2.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeReadline from "node:readline";

const args = process.argv.slice(2);
if (args.includes("--version")) {
  process.stdout.write("codex-cli 0.156.1\n");
  process.exit(0);
}

const waitsForSignal = process.env.CODEX_MOCK_WAIT_FOR_SIGUSR2 === "1";
const requestLog = process.env.CODEX_MOCK_REQUEST_LOG;
const pidPath = process.env.CODEX_MOCK_PID_PATH;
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

type Id = string | number;
const write = (message: unknown) => process.stdout.write(`${JSON.stringify(message)}\n`);
const notify = (method: string, params: unknown) => write({ method, params });
const seconds = () => Math.floor(Date.now() / 1_000);

const thread = (id: string, cwd: string) => ({
  id,
  environments: [{ environmentId: "local", cwd, runtimeWorkspaceRoots: [cwd] }],
  extra: null,
  sessionId: id,
  forkedFromId: null,
  parentThreadId: null,
  preview: "",
  ephemeral: false,
  section: null,
  sectionEnteredAt: null,
  projectId: null,
  historyMode: "paginated",
  modelProvider: "openai",
  model: "gpt-mock",
  reasoningEffort: null,
  createdAt: seconds(),
  updatedAt: seconds(),
  recencyAt: seconds(),
  status: { type: "idle" },
  path: null,
  cwd,
  cliVersion: "0.156.1",
  originator: "t3code_desktop",
  source: "vscode",
  canAcceptDirectInput: true,
  threadSource: null,
  agentNickname: null,
  agentRole: null,
  gitInfo: null,
  name: null,
  daybreakEnabled: null,
  turns: [],
});
const threadResponse = (id: string, cwd: string) => ({
  thread: thread(id, cwd),
  model: "gpt-mock",
  modelProvider: "openai",
  serviceTier: null,
  disabledPluginIds: [],
  cwd,
  runtimeWorkspaceRoots: [cwd],
  instructionSources: [],
  approvalPolicy: "never",
  approvalsReviewer: "user",
  sandbox: { type: "dangerFullAccess" },
  activePermissionProfile: { id: ":danger-full-access", extends: null },
  reasoningEffort: null,
  multiAgentMode: "explicitRequestOnly",
});

const running = new Map<string, { readonly turnId: string; interrupted: boolean }>();

const playTurn = async (threadId: string, turnId: string, text: string) => {
  const startedAt = seconds();
  const turn = (status: string, items: ReadonlyArray<unknown> = []) => ({
    id: turnId,
    items,
    itemsView: status === "inProgress" ? "notLoaded" : "summary",
    status,
    error: null,
    startedAt,
    completedAt: status === "inProgress" ? null : seconds(),
    durationMs: null,
  });
  const scoped = { threadId, turnId };
  notify("thread/status/changed", { threadId, status: { type: "active", activeFlags: [] } });
  notify("turn/started", { threadId, turn: turn("inProgress") });
  const userItem = {
    type: "userMessage",
    id: NodeCrypto.randomUUID(),
    clientId: null,
    content: [{ type: "text", text, text_elements: [] }],
  };
  notify("item/started", { item: userItem, ...scoped, startedAtMs: Date.now() });
  notify("item/completed", { item: userItem, ...scoped, completedAtMs: Date.now() });
  const messageId = `msg_${NodeCrypto.randomUUID()}`;
  const message = (body: string) => ({
    type: "agentMessage",
    id: messageId,
    text: body,
    phase: "final_answer",
    memoryCitation: null,
    delivery: null,
    questions: null,
  });
  notify("item/started", { item: message(""), ...scoped, startedAtMs: Date.now() });
  const background = text === "background" ? backgroundCommand(scoped) : undefined;
  let body = "";
  const say = (delta: string) => {
    body += delta;
    notify("item/agentMessage/delta", { ...scoped, itemId: messageId, delta });
  };
  if (waitsForSignal) {
    say("before release. ");
    if (pidPath !== undefined) NodeFS.appendFileSync(pidPath, `${process.pid}\n`);
    await released();
  }
  const state = running.get(threadId);
  if (state?.interrupted !== true)
    say(waitsForSignal ? "after release. " : "hello from mock codex");
  notify("item/completed", { item: message(body), ...scoped, completedAtMs: Date.now() });
  notify("thread/status/changed", { threadId, status: { type: "idle" } });
  running.delete(threadId);
  notify("turn/completed", {
    threadId,
    turn: turn(state?.interrupted === true ? "interrupted" : "completed", [message(body)]),
  });
  await background?.();
};

const backgroundCommand = (scoped: { readonly threadId: string; readonly turnId: string }) => {
  const id = `call_${NodeCrypto.randomUUID()}`;
  const item = (status: "inProgress" | "completed") => ({
    type: "commandExecution",
    id,
    command: "sleep 600",
    cwd: process.cwd(),
    processId: "4242",
    source: "unifiedExecStartup",
    status,
    commandActions: [{ type: "unknown", command: "sleep 600" }],
    aggregatedOutput: status === "completed" ? "done\n" : null,
    exitCode: status === "completed" ? 0 : null,
    durationMs: status === "completed" ? 1_000 : null,
  });
  notify("item/started", { item: item("inProgress"), ...scoped, startedAtMs: Date.now() });
  return async () => {
    await released();
    notify("item/completed", { item: item("completed"), ...scoped, completedAtMs: Date.now() });
  };
};

const results: Record<string, (params: Record<string, unknown>) => unknown> = {
  initialize: () => ({
    userAgent: "t3code_desktop/0.156.1 (mock)",
    codexHome: process.env.CODEX_HOME ?? process.cwd(),
    platformFamily: "unix",
    platformOs: "macos",
  }),
  "account/read": () => ({ account: { type: "apiKey" }, requiresOpenaiAuth: false }),
  "skills/list": () => ({ data: [] }),
  "model/list": () => ({
    data: [
      {
        id: "gpt-mock",
        model: "gpt-mock",
        displayName: "GPT Mock",
        description: "Mock model",
        hidden: false,
        isDefault: true,
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: [{ reasoningEffort: "medium", description: "Medium" }],
      },
    ],
    nextCursor: null,
  }),
  "config/read": () => ({ config: {}, origins: {} }),
  "thread/start": (params) => {
    const response = threadResponse(
      NodeCrypto.randomUUID(),
      typeof params.cwd === "string" ? params.cwd : process.cwd(),
    );
    setImmediate(() => notify("thread/started", { thread: response.thread }));
    return response;
  },
  "thread/resume": (params) =>
    threadResponse(
      String(params.threadId),
      typeof params.cwd === "string" ? params.cwd : process.cwd(),
    ),
  "thread/name/set": (params) => {
    setImmediate(() =>
      notify("thread/name/updated", { threadId: params.threadId, threadName: params.name }),
    );
    return {};
  },
  "turn/start": (params) => {
    const threadId = String(params.threadId);
    const turnId = NodeCrypto.randomUUID();
    running.set(threadId, { turnId, interrupted: false });
    const input = Array.isArray(params.input) ? params.input : [];
    const text = input
      .map((part: { readonly text?: unknown }) => (typeof part.text === "string" ? part.text : ""))
      .join("");
    setImmediate(() => void playTurn(threadId, turnId, text));
    return {
      turn: {
        id: turnId,
        items: [],
        itemsView: "notLoaded",
        status: "inProgress",
        error: null,
        startedAt: null,
        completedAt: null,
        durationMs: null,
      },
    };
  },
  "turn/interrupt": (params) => {
    const state = running.get(String(params.threadId));
    if (state !== undefined) {
      state.interrupted = true;
      const waiter = releaseWaiters.shift();
      waiter?.();
    }
    return {};
  },
};

const input = NodeReadline.createInterface({ input: process.stdin });
input.on("line", (line) => {
  let message: { readonly id?: Id; readonly method?: string; readonly params?: unknown };
  try {
    message = JSON.parse(line) as typeof message;
  } catch {
    return;
  }
  if (requestLog !== undefined && typeof message.method === "string") {
    NodeFS.appendFileSync(
      requestLog,
      `${JSON.stringify({ pid: process.pid, method: message.method })}\n`,
    );
  }
  if (typeof message.method !== "string" || message.id === undefined) return;
  const answer = results[message.method];
  const params =
    message.params !== null && typeof message.params === "object"
      ? (message.params as Record<string, unknown>)
      : {};
  if (answer === undefined) {
    write({ id: message.id, error: { code: -32601, message: `Unknown method ${message.method}` } });
    return;
  }
  write({ id: message.id, result: answer(params) });
});
input.on("close", () => process.exit(0));

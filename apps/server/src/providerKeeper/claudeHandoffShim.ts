import type { HandoffLaunch, HandoffShim, HandoffShimOutput } from "./handoffProtocol.ts";

/**
 * Lets a server take over a live Claude Code CLI (stream-json) that an earlier server left running.
 * The CLI accepts a repeated `initialize` (replacing hooks) and `mcp_set_servers` mid-turn, so a
 * successor's handshake reaches it directly; the shim holds the running turn's output back until
 * the successor's restart continuation joins it, and that continuation's prompt never reaches the
 * CLI.
 */

type Json = Record<string, unknown>;

export interface ClaudeLaunchFingerprint {
  readonly scriptPrefix: ReadonlyArray<string>;
  readonly model: string | undefined;
  readonly permissionMode: string | undefined;
  readonly allowDangerouslySkipPermissions: boolean;
  readonly tools: string | undefined;
  readonly disallowedTools: string | undefined;
  readonly resumeSessionAt: string | undefined;
}

export interface ClaudeHandoffSnapshot {
  readonly sessionId: string | undefined;
  /** The CLI's last `system/init`, which a successor's view of the turn starts with. */
  readonly init: Json | undefined;
  /** Prompt uuids (in send order) that the CLI has not answered with a matching `result`. */
  readonly pendingPrompts: ReadonlyArray<string | undefined>;
  /** Control requests the old server sent and the CLI has not answered. */
  readonly unanswered: ReadonlyArray<string>;
  readonly initialized: boolean;
  readonly hasSdkMcpServers: boolean;
  readonly launch: ClaudeLaunchFingerprint | undefined;
}

const DECLINED = "The turn ended when its server was replaced.";

const parse = (line: string): Json | undefined => {
  try {
    const value = JSON.parse(line) as unknown;
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Json)
      : undefined;
  } catch {
    return undefined;
  }
};
const record = (value: unknown): Json | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : undefined;
const text = (value: unknown) => (typeof value === "string" ? value : undefined);
const line = (message: Json) => JSON.stringify(message);

const controlError = (requestId: string) =>
  line({
    type: "control_response",
    response: { subtype: "error", request_id: requestId, error: DECLINED },
  });

const echoedPromptUuids = (message: Json): ReadonlyArray<string> => {
  const uuids = message.user_message_uuids;
  if (Array.isArray(uuids)) {
    return uuids.filter((uuid): uuid is string => typeof uuid === "string");
  }
  const uuid = text(message.user_message_uuid);
  return uuid === undefined ? [] : [uuid];
};

const isEmptyTaskNotificationResult = (message: Json): boolean => {
  const origin = record(message.origin);
  return (
    message.type === "result" &&
    origin?.kind === "task-notification" &&
    message.num_turns === 0
  );
};

const readFlagValue = (args: ReadonlyArray<string>, flag: string): string | undefined => {
  const prefix = `${flag}=`;
  for (let index = 0; index < args.length; index++) {
    const entry = args[index]!;
    if (entry === flag) return args[index + 1];
    if (entry.startsWith(prefix)) return entry.slice(prefix.length);
  }
  return undefined;
};

const hasFlag = (args: ReadonlyArray<string>, flag: string): boolean => {
  const prefix = `${flag}=`;
  return args.some((entry) => entry === flag || entry.startsWith(prefix));
};

export const claudeLaunchFingerprint = (args: ReadonlyArray<string>): ClaudeLaunchFingerprint => {
  const outputFormatIndex = args.findIndex(
    (entry) => entry === "--output-format" || entry.startsWith("--output-format="),
  );
  return {
    scriptPrefix: outputFormatIndex === -1 ? [] : args.slice(0, outputFormatIndex),
    model: readFlagValue(args, "--model"),
    permissionMode: readFlagValue(args, "--permission-mode"),
    allowDangerouslySkipPermissions: hasFlag(args, "--allow-dangerously-skip-permissions"),
    tools: readFlagValue(args, "--tools"),
    disallowedTools: readFlagValue(args, "--disallowedTools"),
    resumeSessionAt: readFlagValue(args, "--resume-session-at"),
  };
};

const sameArray = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) =>
  left.length === right.length && left.every((value, index) => value === right[index]);

/**
 * A successor relaunches Claude with `--resume` instead of `--session-id`, so exact argv matching
 * would always miss. Instead verify the launch properties that cannot change on a live CLI.
 */
export const claudeHandoffCompatible = (
  snapshot: unknown,
  launch: HandoffLaunch,
): boolean => {
  const held = record(snapshot) as Partial<ClaudeHandoffSnapshot> | undefined;
  if (held?.launch === undefined) return false;
  if (hasFlag(launch.args, "--fork-session") || hasFlag(launch.args, "--continue")) {
    return false;
  }
  const next = claudeLaunchFingerprint(launch.args);
  return (
    sameArray(held.launch.scriptPrefix, next.scriptPrefix) &&
    held.launch.model === next.model &&
    held.launch.permissionMode === next.permissionMode &&
    held.launch.allowDangerouslySkipPermissions === next.allowDangerouslySkipPermissions &&
    held.launch.tools === next.tools &&
    held.launch.disallowedTools === next.disallowedTools &&
    held.launch.resumeSessionAt === next.resumeSessionAt
  );
};

/** What a server still asks a CLI it handed over: control requests fail at once. */
export const refuseClaudeControl = (raw: string): ReadonlyArray<string> => {
  const message = parse(raw);
  const requestId = text(message?.request_id);
  return message?.type === "control_request" && requestId !== undefined
    ? [controlError(requestId)]
    : [];
};

export const makeClaudeHandoffShim = (
  input: {
    readonly sessionKey?: string | undefined;
    readonly launch?: HandoffLaunch | undefined;
    readonly adopted?: ClaudeHandoffSnapshot | undefined;
  } = {},
): Omit<HandoffShim, "holdable" | "refuse"> & { readonly holdable: () => boolean } => {
  const adopted = input.adopted;
  let sessionId = adopted?.sessionId ?? input.sessionKey;
  let init = adopted?.init;
  const pendingPrompts: Array<string | undefined> = [...(adopted?.pendingPrompts ?? [])];
  const unanswered = new Set(adopted?.unanswered ?? []);
  let initialized = adopted?.initialized ?? false;
  let hasSdkMcpServers = adopted?.hasSdkMcpServers ?? false;
  const launchFingerprint =
    input.launch !== undefined ? claudeLaunchFingerprint(input.launch.args) : adopted?.launch;
  /** Control requests this server sent and the CLI has not answered (request_id -> subtype). */
  const sent = new Map<string, string>();
  /** Control requests the CLI sent and this server has not answered (request_id -> subtype). */
  const asked = new Map<string, string>();
  // A successor sees the running turn only once its continuation joins it.
  let awaiting = adopted !== undefined && pendingPrompts.length > 0;
  let joining = false;
  const waiting: Array<{ readonly line: string; readonly message: Json }> = [];
  /** Prompts held back until the orphaned turn's interrupt lands. */
  const deferred: Array<{ readonly raw: string; readonly uuid: string | undefined }> = [];
  let interrupting = false;
  let internalRequests = 0;

  /** True when `message` settles at least one prompt in `pendingPrompts`. */
  const settlesPendingPrompt = (message: Json): boolean => {
    if (message.type !== "result" || pendingPrompts.length === 0) return false;
    if (isEmptyTaskNotificationResult(message)) return false;
    const echoed = echoedPromptUuids(message);
    if (echoed.length > 0) {
      return pendingPrompts.some((uuid) => uuid !== undefined && echoed.includes(uuid));
    }
    const originKind = text(record(message.origin)?.kind);
    return originKind === undefined || originKind === "human";
  };

  const applyResult = (message: Json) => {
    if (!settlesPendingPrompt(message)) return;
    const echoed = echoedPromptUuids(message);
    if (echoed.length > 0) {
      for (let index = pendingPrompts.length - 1; index >= 0; index--) {
        const uuid = pendingPrompts[index];
        if (uuid !== undefined && echoed.includes(uuid)) {
          pendingPrompts.splice(index, 1);
        }
      }
      return;
    }
    pendingPrompts.shift();
  };

  const observe = (message: Json) => {
    switch (message.type) {
      case "system":
        if (message.subtype === "init") {
          init = message;
          sessionId = text(message.session_id) ?? sessionId;
        }
        return;
      case "result":
        applyResult(message);
        return;
      case "control_request": {
        const requestId = text(message.request_id);
        const subtype = text(record(message.request)?.subtype);
        if (requestId !== undefined) asked.set(requestId, subtype ?? "");
        return;
      }
      case "control_cancel_request": {
        const requestId = text(message.request_id);
        if (requestId !== undefined) asked.delete(requestId);
        return;
      }
    }
  };

  const release = (): Array<string> => {
    const queued = waiting.splice(0);
    const hasQueuedInit = queued.some(
      ({ message }) => message.type === "system" && message.subtype === "init",
    );
    const prefix = init !== undefined && !hasQueuedInit ? [line(init)] : [];
    for (const { message } of queued) observe(message);
    return [...prefix, ...queued.map((entry) => entry.line)];
  };

  /** Declines CLI control requests that were queued while awaiting and never cancelled. */
  const declineQueuedRequests = (
    queued: ReadonlyArray<{ readonly line: string; readonly message: Json }>,
  ): Array<string> => {
    const open = new Set<string>();
    for (const { message } of queued) {
      const requestId = text(message.request_id);
      if (requestId === undefined) continue;
      if (message.type === "control_request") open.add(requestId);
      else if (message.type === "control_cancel_request") open.delete(requestId);
    }
    return [...open].map(controlError);
  };

  /** The orphaned turn ended or was interrupted: the prompts that waited for it reach the CLI. */
  const endOrphan = (): Array<string> => {
    awaiting = false;
    interrupting = false;
    pendingPrompts.splice(0);
    const prompts = deferred.splice(0);
    for (const entry of prompts) pendingPrompts.push(entry.uuid);
    return prompts.map((entry) => entry.raw);
  };

  const fromAgent = (raw: string): HandoffShimOutput => {
    const message = parse(raw);
    if (message === undefined) return { toClient: awaiting ? [] : [raw], toAgent: [] };
    if (message.type === "control_response") {
      const response = record(message.response);
      const requestId = text(response?.request_id);
      if (requestId !== undefined && unanswered.delete(requestId)) {
        return { toClient: [], toAgent: [] };
      }
      if (requestId !== undefined) {
        const subtype = sent.get(requestId);
        sent.delete(requestId);
        if (subtype === "initialize" && response?.subtype === "success") {
          initialized = true;
        }
      }
      return { toClient: [raw], toAgent: [] };
    }
    if (awaiting && interrupting) {
      // Nobody will see or answer what the interrupted turn still sends.
      if (settlesPendingPrompt(message)) return { toClient: [], toAgent: endOrphan() };
      const requestId = text(message.request_id);
      return {
        toClient: [],
        toAgent:
          message.type === "control_request" && requestId !== undefined
            ? [controlError(requestId)]
            : [],
      };
    }
    if (awaiting) {
      waiting.push({ line: raw, message });
      return { toClient: [], toAgent: [] };
    }
    observe(message);
    return { toClient: [raw], toAgent: [] };
  };

  const fromClient = (raw: string): HandoffShimOutput => {
    const message = parse(raw);
    if (message === undefined) return { toClient: [], toAgent: [raw] };
    switch (message.type) {
      case "control_request": {
        const requestId = text(message.request_id);
        const request = record(message.request);
        const subtype = text(request?.subtype);
        if (requestId !== undefined) sent.set(requestId, subtype ?? "");
        if (subtype === "initialize") {
          const sdkMcpServers = request?.sdkMcpServers;
          hasSdkMcpServers = Array.isArray(sdkMcpServers) && sdkMcpServers.length > 0;
        }
        return { toClient: [], toAgent: [raw] };
      }
      case "control_response": {
        const requestId = text(record(message.response)?.request_id);
        if (requestId !== undefined) asked.delete(requestId);
        return { toClient: [], toAgent: [raw] };
      }
      case "user": {
        if (message.parent_tool_use_id != null) return { toClient: [], toAgent: [raw] };
        const promptUuid = text(message.uuid);
        if (awaiting && joining) {
          // The restart continuation joins the turn the CLI is still running.
          joining = false;
          awaiting = false;
          return { toClient: release(), toAgent: [] };
        }
        if (awaiting) {
          // No continuation joined the turn: it ends before this prompt reaches the CLI.
          deferred.push({ raw, uuid: promptUuid });
          if (interrupting) return { toClient: [], toAgent: [] };
          const queued = waiting.splice(0);
          const declined = declineQueuedRequests(queued);
          if (queued.some(({ message: earlier }) => settlesPendingPrompt(earlier))) {
            return { toClient: [], toAgent: [...declined, ...endOrphan()] };
          }
          interrupting = true;
          const interruptId = `t3-handoff-${++internalRequests}`;
          unanswered.add(interruptId);
          return {
            toClient: [],
            toAgent: [
              ...declined,
              line({
                type: "control_request",
                request_id: interruptId,
                request: { subtype: "interrupt" },
              }),
            ],
          };
        }
        pendingPrompts.push(promptUuid);
        return { toClient: [], toAgent: [raw] };
      }
      default:
        return { toClient: [], toAgent: [raw] };
    }
  };

  return {
    fromAgent,
    fromClient,
    continueInFlightPrompt: (id) => {
      if (!awaiting || id !== sessionId) return false;
      joining = true;
      return true;
    },
    inFlightPromptUuid: (id) => (awaiting && id === sessionId ? pendingPrompts[0] : undefined),
    // Hold only a settled-init single-prompt turn with no pending approvals/hooks/control requests
    // and no in-process SDK MCP servers that would die with this server.
    holdable: () =>
      initialized &&
      !hasSdkMcpServers &&
      !awaiting &&
      pendingPrompts.length === 1 &&
      asked.size === 0 &&
      sent.size === 0,
    sessionIds: () => (sessionId === undefined ? [] : [sessionId]),
    snapshot: (): ClaudeHandoffSnapshot => ({
      sessionId,
      init,
      pendingPrompts: [...pendingPrompts],
      unanswered: [...unanswered, ...sent.keys()],
      initialized,
      hasSdkMcpServers,
      launch: launchFingerprint,
    }),
  };
};

/**
 * Lets a server take over a live ACP connection an earlier server left running. A successor answers
 * the new client's handshake from the recorded snapshot and joins its restart continuation to the
 * turn still running, so the agent never sees a second handshake or prompt. With `handOffIdle`, an
 * agent with no prompt open is handed over too, and its continuation ends at once, unseen.
 */

import type { HoldBlocker } from "@t3tools/provider-core/server/ProcessKeeper";

export type AcpJsonRpcId = string | number;

export interface AcpHandoffSnapshot {
  readonly version: 1;
  readonly nextAgentRequestId: number;
  readonly initialize: unknown;
  readonly sessions: ReadonlyArray<{
    readonly sessionId: string;
    readonly setup: Readonly<Record<string, unknown>>;
    /** The agent's last `available_commands_update` line; agents send it once per session setup. */
    readonly commands?: string;
  }>;
  /** Client requests the agent has not answered, by the id the agent saw. */
  readonly pendingOutgoing: ReadonlyArray<{
    readonly id: AcpJsonRpcId;
    readonly method: string;
    readonly sessionId?: string;
  }>;
  /** Agent requests no client has answered, as the agent sent them. */
  readonly pendingIncoming: ReadonlyArray<{
    readonly id: AcpJsonRpcId;
    readonly method: string;
    readonly sessionId?: string;
    readonly line: string;
  }>;
  /** Agent lines held for a session whose running turn no client has joined yet. */
  readonly queued: ReadonlyArray<{ readonly sessionId: string; readonly line: string }>;
  /** Prompt responses that arrived before a client joined their turn. */
  readonly completedPrompts: ReadonlyArray<{ readonly sessionId: string; readonly line: string }>;
  /** Sessions handed over with no prompt open, whose output waits for their continuation. */
  readonly idle?: ReadonlyArray<string>;
}

export interface AcpHandoffShimOptions {
  /**
   * The agent goes on working after its prompt ends and reports back by itself, so it is handed
   * over with no prompt open when its thread is continued.
   */
  readonly handOffIdle?: boolean | undefined;
}

export interface AcpShimOutput {
  readonly toClient: ReadonlyArray<string>;
  readonly toAgent: ReadonlyArray<string>;
}

export interface AcpHandoffShim {
  readonly fromAgent: (line: string) => AcpShimOutput;
  readonly fromClient: (line: string) => AcpShimOutput;
  /**
   * Marks the next `session/prompt` for `sessionId` as the continuation of the turn the agent is
   * still running. False when there is no such turn, and the prompt then goes to the agent.
   */
  readonly continueInFlightPrompt: (sessionId: string) => boolean;
  /**
   * Why a successor cannot carry the agent on. Undefined when a turn is running (or `handOffIdle`)
   * and nothing waits on a person.
   */
  readonly holdBlocker: () => HoldBlocker | undefined;
  readonly sessionIds: () => ReadonlyArray<string>;
  readonly snapshot: () => AcpHandoffSnapshot;
}

type JsonObject = Record<string, unknown>;

interface Outgoing {
  /** Undefined for requests an earlier server sent: nobody here waits for their response. */
  readonly clientId: AcpJsonRpcId | undefined;
  readonly method: string;
  readonly sessionId: string | undefined;
  readonly params: unknown;
}

interface Incoming {
  readonly id: AcpJsonRpcId;
  readonly method: string;
  readonly sessionId: string | undefined;
  readonly line: string;
}

/** A turn the agent is running for a client that no longer exists. */
interface Orphan {
  promptKey: string | undefined;
  completed: JsonObject | undefined;
  /** Handed over with no prompt open: there is no turn to end, only output to pass on. */
  idle: boolean;
  queue: Array<string>;
  continueRequested: boolean;
  /** A new prompt that waits for the cancelled orphan turn to finish. */
  replacement: string | undefined;
}

const NONE: AcpShimOutput = { toClient: [], toAgent: [] };
const PERSON_WAITS = new Set(["session/request_permission", "elicitation/create"]);
const SESSION_RESTORE = new Set(["session/load", "session/resume"]);
const SESSION_SETUP = new Set(["session/new", "session/load", "session/resume", "session/fork"]);

const idKey = (id: AcpJsonRpcId) => `${typeof id}:${id}`;

const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isId = (value: unknown): value is AcpJsonRpcId =>
  typeof value === "string" || (typeof value === "number" && Number.isFinite(value));

const parse = (line: string): JsonObject | undefined => {
  try {
    const value: unknown = JSON.parse(line);
    return isObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
};

const sessionIdOf = (params: unknown): string | undefined =>
  isObject(params) && typeof params.sessionId === "string" ? params.sessionId : undefined;

const encode = (message: JsonObject) => JSON.stringify(message);

const result = (id: AcpJsonRpcId, value: unknown) =>
  encode({ jsonrpc: "2.0", id, result: value ?? null });

export function makeAcpHandoffShim(
  adopted?: AcpHandoffSnapshot,
  options: AcpHandoffShimOptions = {},
): AcpHandoffShim {
  let nextAgentId = adopted?.nextAgentRequestId ?? 1;
  let initialize: unknown = adopted?.initialize;
  const sessions = new Map<string, JsonObject>(
    adopted?.sessions.map((session) => [session.sessionId, { ...session.setup }]) ?? [],
  );
  const commands = new Map<string, string>(
    adopted?.sessions.flatMap((session) =>
      session.commands === undefined ? [] : [[session.sessionId, session.commands] as const],
    ) ?? [],
  );
  const outgoing = new Map<string, Outgoing>();
  const incoming = new Map<string, Incoming>();
  const orphans = new Map<string, Orphan>();
  /** Agent requests to hand the client once it restores their session. */
  const afterRestore = new Map<string, Array<string>>();
  const restored = new Set<string>();

  const orphanFor = (sessionId: string) => {
    let orphan = orphans.get(sessionId);
    if (orphan === undefined) {
      orphan = {
        promptKey: undefined,
        completed: undefined,
        idle: false,
        queue: [],
        continueRequested: false,
        replacement: undefined,
      };
      orphans.set(sessionId, orphan);
    }
    return orphan;
  };

  if (adopted !== undefined) {
    for (const pending of adopted.pendingOutgoing) {
      const key = idKey(pending.id);
      outgoing.set(key, {
        clientId: undefined,
        method: pending.method,
        sessionId: pending.sessionId,
        params: undefined,
      });
      if (pending.method === "session/prompt" && pending.sessionId !== undefined) {
        orphanFor(pending.sessionId).promptKey = key;
      }
    }
    for (const completed of adopted.completedPrompts) {
      const message = parse(completed.line);
      if (message !== undefined) orphanFor(completed.sessionId).completed = message;
    }
    for (const sessionId of adopted.idle ?? []) orphanFor(sessionId).idle = true;
    for (const queued of adopted.queued) orphanFor(queued.sessionId).queue.push(queued.line);
    for (const pending of adopted.pendingIncoming) {
      incoming.set(idKey(pending.id), { ...pending, sessionId: pending.sessionId });
      const orphan = pending.sessionId === undefined ? undefined : orphans.get(pending.sessionId);
      if (orphan !== undefined) orphan.queue.push(pending.line);
      else {
        const sessionId = pending.sessionId ?? "";
        afterRestore.set(sessionId, [...(afterRestore.get(sessionId) ?? []), pending.line]);
      }
    }
  }

  const promptOpen = (sessionId: string) =>
    [...outgoing.values()].some(
      (request) => request.method === "session/prompt" && request.sessionId === sessionId,
    );

  const patchSession = (sessionId: string | undefined, patch: (setup: JsonObject) => void) => {
    if (sessionId === undefined) return;
    const setup = sessions.get(sessionId);
    if (setup !== undefined) patch(setup);
  };

  const recordAgentState = (message: JsonObject, line: string) => {
    if (message.method !== "session/update" || !isObject(message.params)) return;
    const update = message.params.update;
    if (!isObject(update)) return;
    const sessionId = sessionIdOf(message.params);
    if (update.sessionUpdate === "available_commands_update" && sessionId !== undefined) {
      commands.set(sessionId, line);
    } else if (
      update.sessionUpdate === "config_option_update" &&
      Array.isArray(update.configOptions)
    ) {
      patchSession(sessionId, (setup) => {
        setup.configOptions = update.configOptions;
      });
    } else if (
      update.sessionUpdate === "current_mode_update" &&
      typeof update.currentModeId === "string"
    ) {
      patchSession(sessionId, (setup) => {
        if (isObject(setup.modes))
          setup.modes = { ...setup.modes, currentModeId: update.currentModeId };
      });
    }
  };

  const recordResponse = (request: Outgoing, value: unknown) => {
    const params = isObject(request.params) ? request.params : {};
    switch (request.method) {
      case "initialize":
        initialize ??= value;
        return;
      case "session/set_config_option":
        if (isObject(value) && Array.isArray(value.configOptions)) {
          patchSession(request.sessionId, (setup) => {
            setup.configOptions = value.configOptions;
          });
        }
        return;
      case "session/set_mode":
        patchSession(request.sessionId, (setup) => {
          if (isObject(setup.modes) && typeof params.modeId === "string") {
            setup.modes = { ...setup.modes, currentModeId: params.modeId };
          }
        });
        return;
      case "session/set_model":
        patchSession(request.sessionId, (setup) => {
          if (isObject(setup.models) && typeof params.modelId === "string") {
            setup.models = { ...setup.models, currentModelId: params.modelId };
          }
        });
        return;
    }
    if (!SESSION_SETUP.has(request.method) || !isObject(value)) return;
    const sessionId =
      typeof value.sessionId === "string" ? value.sessionId : sessionIdOf(request.params);
    if (sessionId !== undefined) {
      const { sessionId: _sessionId, ...setup } = value;
      sessions.set(sessionId, setup);
    }
  };

  /** Ends a prompt the agent never sees the way the negotiated protocol ends one: ACP v2 by idling. */
  const endedUnseen = (sessionId: string, clientId: AcpJsonRpcId): Array<string> =>
    isObject(initialize) &&
    typeof initialize.protocolVersion === "number" &&
    initialize.protocolVersion >= 2
      ? [
          encode({
            jsonrpc: "2.0",
            method: "session/update",
            params: {
              sessionId,
              update: { sessionUpdate: "state_update", state: "idle", stopReason: "end_turn" },
            },
          }),
          result(clientId, {}),
        ]
      : [result(clientId, { stopReason: "end_turn" })];

  const forwardRequest = (message: JsonObject, clientId: AcpJsonRpcId): string => {
    const agentId = nextAgentId++;
    const method = message.method as string;
    outgoing.set(idKey(agentId), {
      clientId,
      method,
      sessionId: sessionIdOf(message.params),
      params: message.params,
    });
    return encode({ ...message, id: agentId });
  };

  /** Answers an agent request of a cancelled turn, which no client will ever see. */
  const declineForGoneClient = (request: JsonObject): Array<string> => {
    if (!isId(request.id) || typeof request.method !== "string") return [];
    incoming.delete(idKey(request.id));
    return [
      request.method === "session/request_permission"
        ? result(request.id, { outcome: { outcome: "cancelled" } })
        : encode({
            jsonrpc: "2.0",
            id: request.id,
            error: { code: -32800, message: "The turn was cancelled." },
          }),
    ];
  };

  /** Lets an orphaned turn end so a new prompt can follow it. */
  const cancelOrphan = (sessionId: string, orphan: Orphan): Array<string> => {
    const toAgent = [encode({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } })];
    for (const line of orphan.queue) {
      const queued = parse(line);
      if (queued !== undefined) toAgent.push(...declineForGoneClient(queued));
    }
    orphan.queue = [];
    return toAgent;
  };

  const fromClient = (line: string): AcpShimOutput => {
    const message = parse(line);
    if (message === undefined) return { toClient: [], toAgent: [line] };
    const method = typeof message.method === "string" ? message.method : undefined;
    if (method === undefined) {
      if (isId(message.id)) incoming.delete(idKey(message.id));
      return { toClient: [], toAgent: [line] };
    }
    if (!isId(message.id)) {
      if (
        method === "$/cancel_request" &&
        isObject(message.params) &&
        isId(message.params.requestId)
      ) {
        const requestId = message.params.requestId;
        for (const [key, request] of outgoing) {
          if (request.clientId === undefined || idKey(request.clientId) !== idKey(requestId))
            continue;
          const agentId = Number(key.slice("number:".length));
          return {
            toClient: [],
            toAgent: [encode({ ...message, params: { ...message.params, requestId: agentId } })],
          };
        }
      }
      return { toClient: [], toAgent: [line] };
    }
    const clientId = message.id;
    const sessionId = sessionIdOf(message.params);
    if (adopted !== undefined && initialize !== undefined) {
      if (method === "initialize") return { toClient: [result(clientId, initialize)], toAgent: [] };
      if (method === "authenticate") return { toClient: [result(clientId, {})], toAgent: [] };
      if (SESSION_RESTORE.has(method) && sessionId !== undefined) {
        const setup = sessions.get(sessionId);
        if (setup !== undefined && !restored.has(sessionId)) {
          restored.add(sessionId);
          const waiting = afterRestore.get(sessionId) ?? [];
          afterRestore.delete(sessionId);
          const announced = commands.get(sessionId);
          return {
            toClient: [
              result(clientId, setup),
              ...(announced === undefined ? [] : [announced]),
              ...waiting,
            ],
            toAgent: [],
          };
        }
      }
    }
    const orphan =
      method === "session/prompt" && sessionId !== undefined ? orphans.get(sessionId) : undefined;
    if (orphan !== undefined && orphan.replacement === undefined) {
      const running = orphan.promptKey === undefined ? undefined : outgoing.get(orphan.promptKey);
      if (
        orphan.continueRequested &&
        (running !== undefined || orphan.completed !== undefined || orphan.idle)
      ) {
        orphans.delete(sessionId!);
        if (running === undefined) {
          const answer =
            orphan.completed === undefined
              ? endedUnseen(sessionId!, clientId)
              : [encode({ ...orphan.completed, id: clientId })];
          return { toClient: [...orphan.queue, ...answer], toAgent: [] };
        }
        outgoing.set(orphan.promptKey!, { ...running, clientId });
        return { toClient: orphan.queue, toAgent: [] };
      }
      if (orphan.idle && running === undefined) {
        // No turn to end: the output since the handoff reaches the client before the new prompt.
        orphans.delete(sessionId!);
        return { toClient: orphan.queue, toAgent: [forwardRequest(message, clientId)] };
      }
      // Anything but the continuation starts a new turn, so the orphaned one ends first.
      const toAgent = cancelOrphan(sessionId!, orphan);
      const prompt = forwardRequest(message, clientId);
      if (running === undefined) {
        orphans.delete(sessionId!);
        return { toClient: [], toAgent: [...toAgent, prompt] };
      }
      orphan.replacement = prompt;
      return { toClient: [], toAgent };
    }
    return { toClient: [], toAgent: [forwardRequest(message, clientId)] };
  };

  const fromAgent = (line: string): AcpShimOutput => {
    const message = parse(line);
    if (message === undefined) return { toClient: [line], toAgent: [] };
    const method = typeof message.method === "string" ? message.method : undefined;
    if (method === undefined) {
      if (!isId(message.id)) return { toClient: [line], toAgent: [] };
      const key = idKey(message.id);
      const request = outgoing.get(key);
      if (request === undefined) return { toClient: [line], toAgent: [] };
      outgoing.delete(key);
      if ("result" in message) recordResponse(request, message.result);
      if (request.clientId !== undefined) {
        return { toClient: [encode({ ...message, id: request.clientId })], toAgent: [] };
      }
      const orphan = request.sessionId === undefined ? undefined : orphans.get(request.sessionId);
      if (request.method !== "session/prompt" || orphan === undefined || orphan.promptKey !== key) {
        return NONE;
      }
      if (orphan.replacement !== undefined) {
        orphans.delete(request.sessionId!);
        return { toClient: [], toAgent: [orphan.replacement] };
      }
      orphan.completed = message;
      orphan.promptKey = undefined;
      return NONE;
    }
    recordAgentState(message, line);
    const sessionId = sessionIdOf(message.params);
    if (isId(message.id)) {
      incoming.set(idKey(message.id), { id: message.id, method, sessionId, line });
    }
    const orphan = sessionId === undefined ? undefined : orphans.get(sessionId);
    if (orphan === undefined) return { toClient: [line], toAgent: [] };
    if (orphan.replacement === undefined) {
      orphan.queue.push(line);
      return NONE;
    }
    return { toClient: [], toAgent: declineForGoneClient(message) };
  };

  const snapshot = (): AcpHandoffSnapshot => {
    const queuedLines = new Set<string>();
    const queued: Array<{ sessionId: string; line: string }> = [];
    const completedPrompts: Array<{ sessionId: string; line: string }> = [];
    for (const [sessionId, orphan] of orphans) {
      for (const line of orphan.queue) {
        queued.push({ sessionId, line });
        queuedLines.add(line);
      }
      if (orphan.completed !== undefined) {
        completedPrompts.push({ sessionId, line: encode(orphan.completed) });
      }
    }
    const idle =
      options.handOffIdle === true
        ? [...sessions.keys()].filter(
            (sessionId) =>
              !promptOpen(sessionId) && orphans.get(sessionId)?.completed === undefined,
          )
        : [];
    return {
      version: 1,
      nextAgentRequestId: nextAgentId,
      initialize,
      sessions: [...sessions].map(([sessionId, setup]) => {
        const announced = commands.get(sessionId);
        return { sessionId, setup, ...(announced === undefined ? {} : { commands: announced }) };
      }),
      pendingOutgoing: [...outgoing].map(([key, request]) => ({
        id: key.startsWith("number:")
          ? Number(key.slice("number:".length))
          : key.slice("string:".length),
        method: request.method,
        ...(request.sessionId === undefined ? {} : { sessionId: request.sessionId }),
      })),
      pendingIncoming: [...incoming.values()]
        .filter((request) => !queuedLines.has(request.line))
        .map((request) => ({
          id: request.id,
          method: request.method,
          ...(request.sessionId === undefined ? {} : { sessionId: request.sessionId }),
          line: request.line,
        })),
      queued,
      completedPrompts,
      ...(idle.length === 0 ? {} : { idle }),
    };
  };

  return {
    fromAgent,
    fromClient,
    continueInFlightPrompt: (sessionId) => {
      const orphan = orphans.get(sessionId);
      if (orphan === undefined || orphan.replacement !== undefined) return false;
      orphan.continueRequested = true;
      return true;
    },
    holdBlocker: () => {
      if (initialize === undefined) return "starting";
      if ([...incoming.values()].some((request) => PERSON_WAITS.has(request.method)))
        return "agent-request-open";
      const working =
        options.handOffIdle === true
          ? sessions.size > 0
          : [...outgoing.values()].some((request) => request.method === "session/prompt");
      return working ? undefined : "idle";
    },
    sessionIds: () => [...sessions.keys()],
    snapshot,
  };
}

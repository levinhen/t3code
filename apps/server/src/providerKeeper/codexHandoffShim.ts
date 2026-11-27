import type { HandoffShim, HandoffShimOutput } from "./handoffProtocol.ts";

/**
 * Lets a server take over a live Codex app-server that an earlier server left running. One
 * app-server serves every thread of a provider instance; a successor answers `initialize` and the
 * resume of a thread this process already has loaded from the snapshot, and joins its restart
 * continuation's `turn/start` to the turn Codex is still running.
 */

type Id = string | number;
type Json = Record<string, unknown>;

// The adapter names each native thread's T3 thread in its shell config (CodexAdapterV2).
const T3_THREAD_CONFIG_KEY = "shell_environment_policy.set.T3CODE_THREAD_ID";
const INTERRUPT_ERROR = { code: -32000, message: "The turn ended when its server was replaced." };

interface CodexThread {
  /** The T3 thread, for threads the adapter started or resumed itself. */
  readonly t3?: string | undefined;
  /** The thread that spawned this subagent thread. */
  readonly parent?: string | undefined;
  /** The last `thread/start` or `thread/resume` result, answered again to a successor's resume. */
  readonly loaded?: Json | undefined;
}

interface CodexRunningTurn {
  readonly threadId: string;
  readonly turn: Json;
  /** The successor has not seen it yet: its output waits for the continuation to join. */
  readonly awaiting: boolean;
  /** It ended while no server was attached; the join answers at once. */
  readonly completed: boolean;
}

export interface CodexHandoffSnapshot {
  readonly initialize: Json | undefined;
  readonly threads: ReadonlyArray<readonly [string, CodexThread]>;
  readonly turns: ReadonlyArray<CodexRunningTurn>;
  /** Agent ids of requests the agent has not answered; their answers have no reader. */
  readonly unanswered: ReadonlyArray<Id>;
  readonly nextAgentId: number;
}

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
const isId = (value: unknown): value is Id =>
  typeof value === "string" || typeof value === "number";
const line = (message: Json) => JSON.stringify(message);

/** The native thread a frame belongs to, if it names one. */
const threadOf = (params: Json | undefined) =>
  text(params?.threadId) ?? text(record(params?.thread)?.id);

export const makeCodexHandoffShim = (
  adopted?: CodexHandoffSnapshot,
): Omit<HandoffShim, "refuse"> => {
  let initialize = adopted?.initialize;
  const threads = new Map(adopted?.threads ?? []);
  const turns = new Map((adopted?.turns ?? []).map((turn) => [turn.threadId, turn]));
  const unanswered = new Set<Id>(adopted?.unanswered ?? []);
  let nextAgentId = adopted?.nextAgentId ?? 1;
  /** Client requests forwarded, by agent id. */
  const forwarded = new Map<
    Id,
    { readonly clientId: Id; readonly method: string; readonly params: Json | undefined }
  >();
  /** Requests the agent sent and the client has not answered. */
  const agentRequests = new Map<Id, { readonly method: string; readonly threadId?: string }>();
  // A successor's client is not listening before it initializes.
  let attached = adopted?.initialize === undefined;
  const beforeAttach: Array<string> = [];
  const waiting = new Map<string, Array<{ readonly line: string; readonly message: Json }>>();
  const joins = new Set<string>();
  /** Turn starts held back until the orphaned turn on their thread has ended. */
  const deferred = new Map<string, Array<Json>>();

  const rootOf = (threadId: string) => {
    let current = threadId;
    for (let depth = 0; depth < 16; depth++) {
      const parent = threads.get(current)?.parent;
      if (parent === undefined) return current;
      current = parent;
    }
    return current;
  };
  const updateThread = (threadId: string, patch: CodexThread) =>
    threads.set(threadId, { ...threads.get(threadId), ...patch });

  const toAgent = (message: Json) => {
    const agentId = nextAgentId++;
    if (isId(message.id)) {
      forwarded.set(agentId, {
        clientId: message.id,
        method: text(message.method) ?? "",
        params: record(message.params),
      });
    }
    return line({ ...message, id: agentId });
  };
  const internalRequest = (method: string, params: Json) => {
    const agentId = nextAgentId++;
    unanswered.add(agentId);
    return line({ id: agentId, method, params });
  };

  /** Tracks turns and thread state; both a successor's joins and the next hold depend on it. */
  const observe = (message: Json) => {
    const params = record(message.params);
    const threadId = threadOf(params);
    switch (message.method) {
      case "serverRequest/resolved":
        if (isId(params?.requestId)) agentRequests.delete(params.requestId);
        return;
      case "turn/started": {
        const turn = record(params?.turn);
        if (threadId === undefined || turn === undefined) return;
        const known = turns.get(threadId);
        turns.set(threadId, {
          threadId,
          turn,
          awaiting: known?.awaiting ?? false,
          completed: false,
        });
        return;
      }
      case "turn/completed": {
        const turn = record(params?.turn);
        const known = threadId === undefined ? undefined : turns.get(threadId);
        if (threadId === undefined || known === undefined) return;
        if (known.awaiting)
          turns.set(threadId, { ...known, turn: turn ?? known.turn, completed: true });
        else turns.delete(threadId);
        return;
      }
      case "thread/status/changed":
      case "thread/name/updated": {
        const loaded = threadId === undefined ? undefined : threads.get(threadId)?.loaded;
        const thread = record(loaded?.thread);
        if (threadId === undefined || loaded === undefined || thread === undefined) return;
        const patch =
          message.method === "thread/status/changed"
            ? { status: params?.status }
            : { name: params?.threadName };
        updateThread(threadId, { loaded: { ...loaded, thread: { ...thread, ...patch } } });
        return;
      }
    }
  };

  /** A subagent thread belongs to its parent's turn; learn that before routing its first frame. */
  const learnParent = (message: Json) => {
    if (message.method !== "thread/started") return;
    const thread = record(record(message.params)?.thread);
    const threadId = text(thread?.id);
    const parent = text(
      record(record(record(thread?.source)?.subAgent)?.thread_spawn)?.parent_thread_id,
    );
    if (threadId !== undefined && parent !== undefined) updateThread(threadId, { parent });
  };

  /** Releases a successor's view of a thread's turn: what the agent did meanwhile, in order. */
  const release = (root: string): Array<string> => {
    const queued = waiting.get(root) ?? [];
    waiting.delete(root);
    for (const { message } of queued) {
      if (isId(message.id) && typeof message.method === "string") {
        agentRequests.set(message.id, { method: message.method, threadId: root });
      }
    }
    return queued.map((entry) => entry.line);
  };

  const fromAgent = (raw: string): HandoffShimOutput => {
    const message = parse(raw);
    if (message === undefined) return { toClient: [raw], toAgent: [] };
    if (!attached) {
      beforeAttach.push(raw);
      return { toClient: [], toAgent: [] };
    }
    return route(raw, message);
  };

  const route = (raw: string, message: Json): HandoffShimOutput => {
    const isRequest = typeof message.method === "string";
    if (!isRequest && isId(message.id)) {
      if (unanswered.delete(message.id)) return { toClient: [], toAgent: [] };
      const request = forwarded.get(message.id);
      if (request === undefined) return { toClient: [], toAgent: [] };
      forwarded.delete(message.id);
      const result = record(message.result);
      if (result !== undefined) answered(request, result);
      return { toClient: [line({ ...message, id: request.clientId })], toAgent: [] };
    }
    learnParent(message);
    const threadId = threadOf(record(message.params));
    const root = threadId === undefined ? undefined : rootOf(threadId);
    const turn = root === undefined ? undefined : turns.get(root);
    if (root !== undefined && turn?.awaiting === true) {
      if (deferred.has(root)) {
        // The orphaned turn is being interrupted: nobody will see or answer what it still sends.
        observe(message);
        const declined =
          isRequest && isId(message.id) ? [line({ id: message.id, error: INTERRUPT_ERROR })] : [];
        const ended = turns.get(root)?.completed === true;
        return { toClient: [], toAgent: [...declined, ...(ended ? endOrphan(root) : [])] };
      }
      const queue = waiting.get(root) ?? [];
      queue.push({ line: raw, message });
      waiting.set(root, queue);
      observe(message);
      return { toClient: [], toAgent: [] };
    }
    observe(message);
    if (isRequest && isId(message.id)) {
      agentRequests.set(message.id, {
        method: message.method as string,
        ...(root === undefined ? {} : { threadId: root }),
      });
    }
    return { toClient: [raw], toAgent: [] };
  };

  const answered = (
    request: { readonly method: string; readonly params: Json | undefined },
    result: Json,
  ) => {
    const configured = text(record(request.params?.config)?.[T3_THREAD_CONFIG_KEY]);
    switch (request.method) {
      case "initialize":
        initialize = result;
        return;
      case "thread/start":
      case "thread/resume": {
        const threadId = text(record(result.thread)?.id);
        if (threadId === undefined) return;
        updateThread(threadId, {
          loaded: result,
          ...(configured === undefined ? {} : { t3: configured }),
        });
        return;
      }
      case "turn/start": {
        const threadId = text(request.params?.threadId);
        const turn = record(result.turn);
        // turn/started may have come first and carries the start time.
        if (threadId !== undefined && turn !== undefined && !turns.has(threadId)) {
          turns.set(threadId, { threadId, turn, awaiting: false, completed: false });
        }
        return;
      }
    }
  };

  /** Interrupts a turn no continuation joined, declining what it asked while nobody watched. */
  const interruptOrphan = (root: string, running: CodexRunningTurn) => {
    const queued = waiting.get(root) ?? [];
    waiting.delete(root);
    const declined = queued
      .filter(({ message }) => isId(message.id) && typeof message.method === "string")
      .map(({ message }) => line({ id: message.id, error: INTERRUPT_ERROR }));
    if (running.completed) return [...declined, ...endOrphan(root)];
    const turnId = text(running.turn.id);
    return [
      ...declined,
      ...(turnId === undefined
        ? []
        : [internalRequest("turn/interrupt", { threadId: root, turnId })]),
    ];
  };

  /** The orphaned turn ended: the turn starts it held back reach the agent now. */
  const endOrphan = (root: string) => {
    turns.delete(root);
    const starts = deferred.get(root) ?? [];
    deferred.delete(root);
    return starts.map(toAgent);
  };

  const fromClient = (raw: string): HandoffShimOutput => {
    const message = parse(raw);
    if (message === undefined) return { toClient: [], toAgent: [raw] };
    const method = text(message.method);
    if (method === undefined) {
      // An answer to the agent's request.
      if (isId(message.id)) agentRequests.delete(message.id);
      return { toClient: [], toAgent: [raw] };
    }
    if (!isId(message.id)) {
      // Codex is initialized once per process.
      if (method === "initialized" && adopted !== undefined && initialize !== undefined) {
        return { toClient: [], toAgent: [] };
      }
      return { toClient: [], toAgent: [raw] };
    }
    const params = record(message.params);
    if (method === "initialize" && adopted !== undefined && initialize !== undefined) {
      attached = true;
      const ready = beforeAttach.splice(0);
      const routed = ready.map((entry) => route(entry, parse(entry)!));
      return {
        toClient: [
          line({ id: message.id, result: initialize }),
          ...routed.flatMap((r) => r.toClient),
        ],
        toAgent: routed.flatMap((r) => r.toAgent),
      };
    }
    const threadId = text(params?.threadId);
    if (method === "thread/resume" && threadId !== undefined && adopted !== undefined) {
      const loaded = threads.get(threadId)?.loaded;
      if (loaded !== undefined) {
        const configured = text(record(params?.config)?.[T3_THREAD_CONFIG_KEY]);
        if (configured !== undefined) updateThread(threadId, { t3: configured });
        return { toClient: [line({ id: message.id, result: loaded })], toAgent: [] };
      }
    }
    if (method === "turn/start" && threadId !== undefined) {
      const running = turns.get(threadId);
      if (running?.awaiting === true && joins.has(threadId)) {
        joins.delete(threadId);
        // Without a start time the adapter waits for turn/started, which is then still queued.
        const turn = running.turn;
        if (running.completed) turns.delete(threadId);
        else turns.set(threadId, { ...running, awaiting: false });
        return {
          toClient: [line({ id: message.id, result: { turn } }), ...release(threadId)],
          toAgent: [],
        };
      }
      if (running?.awaiting === true) {
        const starts = deferred.get(threadId) ?? [];
        starts.push(message);
        deferred.set(threadId, starts);
        if (starts.length > 1) return { toClient: [], toAgent: [] };
        return { toClient: [], toAgent: interruptOrphan(threadId, running) };
      }
    }
    return { toClient: [], toAgent: [toAgent(message)] };
  };

  return {
    fromAgent,
    fromClient,
    continueInFlightPrompt: (sessionId) => {
      if (turns.get(sessionId)?.awaiting !== true) return false;
      joins.add(sessionId);
      return true;
    },
    holdable: (continued) => {
      if (turns.size === 0 || agentRequests.size > 0) return false;
      for (const request of forwarded.values()) {
        if (request.method.startsWith("turn/") || request.method.startsWith("thread/"))
          return false;
      }
      for (const { threadId } of turns.values()) {
        const thread = threads.get(threadId);
        // Subagents and threads the next server does not continue would run unwatched.
        if (thread?.parent !== undefined || thread?.t3 === undefined || !continued.has(thread.t3)) {
          return false;
        }
      }
      return true;
    },
    sessionIds: () => [...turns.keys()],
    snapshot: (): CodexHandoffSnapshot => ({
      initialize,
      threads: [...threads],
      turns: [...turns.values()].map((turn) => ({ ...turn, awaiting: true })),
      unanswered: [...unanswered, ...forwarded.keys()],
      nextAgentId,
    }),
  };
};

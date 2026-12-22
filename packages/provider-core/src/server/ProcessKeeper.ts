// @effect-diagnostics-next-line nodeBuiltinImport:off -- matches the Node stream types required by SDK spawn hooks.
import type * as NodeStream from "node:stream";

import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

/** The wire protocol a kept agent speaks, which decides how its connection is handed over. */
export type ProcessKeeperProtocol = "acp" | "codex" | "claude";

/**
 * A keeper that joins a restart continuation to an agent left idle with background work answers
 * with a turn of this id prefix. The agent never ran it, so native rollback must not count it.
 */
export const KEPT_IDLE_TURN_PREFIX = "t3-kept-idle:";
export const isKeptIdleTurnId = (turnId: string) => turnId.startsWith(KEPT_IDLE_TURN_PREFIX);

export interface ProcessKeeperSpawnInput {
  readonly protocol: ProcessKeeperProtocol;
  /** Used when the keeper is unavailable. */
  readonly fallback: ChildProcessSpawner.ChildProcessSpawner["Service"];
  /**
   * The session this process serves. A held process serving it is taken over instead of starting
   * a new one, and a later server may take this one over by the same key.
   */
  readonly sessionKey?: string | undefined;
  /** Only agents of threads the next server continues are handed over. */
  readonly threadId?: string | undefined;
  /**
   * The agent goes on working after its prompt ends and reports back by itself, so it is handed
   * over with no prompt open when its thread is continued.
   */
  readonly handOffIdle?: boolean | undefined;
}

export interface ProcessKeeperChildSpawnOptions {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd?: string | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly signal?: AbortSignal | undefined;
}

/** Node ChildProcess-shaped handle returned to SDKs that accept a synchronous spawn hook. */
export interface ProcessKeeperChildProcess {
  readonly pid: number | undefined;
  readonly stdin: NodeStream.Writable;
  readonly stdout: NodeStream.Readable;
  readonly stderr: NodeStream.Readable;
  readonly killed: boolean;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  readonly held: boolean;
  kill(signal?: NodeJS.Signals | number): boolean;
  on(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
  on(event: "error", listener: (error: Error) => void): this;
  on(event: "spawn", listener: () => void): this;
  once(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
  once(event: "error", listener: (error: Error) => void): this;
  once(event: "spawn", listener: () => void): this;
  off(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
  off(event: "error", listener: (error: Error) => void): this;
  off(event: "spawn", listener: () => void): this;
}

/** Why an agent cannot be handed to the next server. The local restart log keeps these. */
export type HoldBlocker =
  /** The agent asked this server something (an approval, a question, a hook) still unanswered. */
  | "agent-request-open"
  /** Background work the next server could not tell apart from a finished turn. */
  | "background-task-unplaced"
  | "idle"
  | "not-continued"
  | "other-thread-running"
  /** The agent started a turn by itself, which no run of the next server continues. */
  | "own-turn-running"
  | "prompts-queued"
  | "sdk-mcp-servers"
  | "server-request-open"
  | "starting"
  | "subagent-running"
  /** An earlier server left the turn running and this one never joined it. */
  | "turn-not-joined";

/**
 * Runs provider agents outside the server process, so a server that hands over (a hot swap of the
 * app) leaves their turns running and the next server takes them over. See
 * docs/internals/07_server-updates.md.
 */
export interface ProcessKeeperShape {
  readonly spawner: (
    input: ProcessKeeperSpawnInput,
  ) => ChildProcessSpawner.ChildProcessSpawner["Service"];
  /**
   * Prepares a synchronous child spawner for SDKs (such as the Claude Agent SDK) that take a spawn
   * callback rather than an Effect ChildProcessSpawner. Undefined when the keeper is unavailable.
   */
  readonly prepareChildSpawner?: (input: {
    readonly protocol: ProcessKeeperProtocol;
    readonly sessionKey?: string | undefined;
    readonly threadId?: string | undefined;
  }) => Effect.Effect<
    ((options: ProcessKeeperChildSpawnOptions) => ProcessKeeperChildProcess) | undefined
  >;
  /**
   * Makes the next turn start for `sessionId` join the turn a previous server left running. False
   * when no such turn exists; the turn then starts as usual.
   */
  readonly continueInFlightPrompt: (sessionId: string) => Effect.Effect<boolean>;
  /**
   * The prompt uuid of the turn an earlier server left running for `sessionId`, when one is
   * waiting to be joined. Lets an adapter that correlates frames by prompt uuid adopt it.
   */
  readonly inFlightPromptUuid?: (sessionId: string) => Effect.Effect<string | undefined>;
  /**
   * Watches the next `continueInFlightPrompt` for `sessionId`, which some adapters call only after
   * their turn start returns. The returned effect tells whether that turn start joined the turn a
   * previous server left running: the agent kept running it and never saw the new prompt.
   */
  readonly watchJoin?: (sessionId: string) => Effect.Effect<Effect.Effect<boolean>>;
}

/** Optional: read it with `Effect.serviceOption`, since only some hosts run a keeper. */
export class ProcessKeeper extends Context.Service<ProcessKeeper, ProcessKeeperShape>()(
  "@t3tools/provider-core/server/ProcessKeeper",
) {}

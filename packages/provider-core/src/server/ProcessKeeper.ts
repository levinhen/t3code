import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

/** The wire protocol a kept agent speaks, which decides how its connection is handed over. */
export type ProcessKeeperProtocol = "acp" | "codex" | "claude";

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
}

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
   * Makes the next turn start for `sessionId` join the turn a previous server left running. False
   * when no such turn exists; the turn then starts as usual.
   */
  readonly continueInFlightPrompt: (sessionId: string) => Effect.Effect<boolean>;
}

/** Optional: read it with `Effect.serviceOption`, since only some hosts run a keeper. */
export class ProcessKeeper extends Context.Service<ProcessKeeper, ProcessKeeperShape>()(
  "@t3tools/provider-core/server/ProcessKeeper",
) {}

import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

export interface ProcessKeeperAcpSpawnInput {
  /** Used when the keeper is unavailable. */
  readonly fallback: ChildProcessSpawner.ChildProcessSpawner["Service"];
  /** A held agent already running this session is taken over instead of starting a new one. */
  readonly resumeSessionId?: string | undefined;
  /** Only agents of threads the next server continues are handed over. */
  readonly threadId?: string | undefined;
}

/**
 * Runs provider agents outside the server process, so a server that hands over (a hot swap of the
 * app) leaves their turns running and the next server takes them over. See
 * docs/internals/07_server-updates.md.
 */
export interface ProcessKeeperShape {
  readonly acpSpawner: (
    input: ProcessKeeperAcpSpawnInput,
  ) => ChildProcessSpawner.ChildProcessSpawner["Service"];
  /**
   * Makes the next prompt for `sessionId` join the turn a previous server left running in process
   * `pid`. False when no such turn exists; the prompt then reaches the agent as usual.
   */
  readonly continueInFlightPrompt: (pid: number, sessionId: string) => Effect.Effect<boolean>;
}

/** Optional: read it with `Effect.serviceOption`, since only some hosts run a keeper. */
export class ProcessKeeper extends Context.Service<ProcessKeeper, ProcessKeeperShape>()(
  "@t3tools/provider-core/server/ProcessKeeper",
) {}

import {
  type AcpHandoffSnapshot,
  makeAcpHandoffShim,
} from "@t3tools/provider-acp/server/handoffShim";
import type { ProcessKeeperProtocol } from "@t3tools/provider-core/server/ProcessKeeper";

import { type CodexHandoffSnapshot, makeCodexHandoffShim } from "./codexHandoffShim.ts";

export interface HandoffShimOutput {
  readonly toClient: ReadonlyArray<string>;
  readonly toAgent: ReadonlyArray<string>;
}

/**
 * A line filter between a server and an agent that records what a later server needs to take
 * the live connection over, and lets that server join the turn the agent is still running.
 */
export interface HandoffShim {
  readonly fromAgent: (line: string) => HandoffShimOutput;
  readonly fromClient: (line: string) => HandoffShimOutput;
  /** Makes the next turn start for `sessionId` join the turn a previous server left running. */
  readonly continueInFlightPrompt: (sessionId: string) => boolean;
  /** Whether every running turn belongs to `threads` and nothing waits on this server. */
  readonly holdable: (threads: ReadonlySet<string>) => boolean;
  /**
   * The answers, once the agent is handed over, to what this server still sends while it shuts
   * down: its requests fail at once instead of waiting out their timeouts.
   */
  readonly refuse: (line: string) => ReadonlyArray<string>;
  /** Native session ids a later server may ask to take over. */
  readonly sessionIds: () => ReadonlyArray<string>;
  readonly snapshot: () => unknown;
}

export interface HandoffProtocol {
  readonly make: (input: {
    /** What the previous server's shim recorded; absent for a new process. */
    readonly snapshot?: unknown;
    /** The thread the process was started for, for protocols whose traffic does not name it. */
    readonly threadId?: string | undefined;
  }) => HandoffShim;
}

/** JSON-RPC requests get an error response; notifications and answers get nothing. */
const refuseJsonRpc = (line: string): ReadonlyArray<string> => {
  let message: { readonly id?: unknown; readonly method?: unknown; readonly jsonrpc?: unknown };
  try {
    message = JSON.parse(line) as typeof message;
  } catch {
    return [];
  }
  if (typeof message.method !== "string" || message.id === undefined || message.id === null) {
    return [];
  }
  const error = { code: -32603, message: "The agent was handed to the next server." };
  const version = message.jsonrpc === undefined ? {} : { jsonrpc: message.jsonrpc };
  return [JSON.stringify({ ...version, id: message.id, error })];
};

/** A process that serves the one thread it was started for. */
const holdableForThread =
  (threadId: string | undefined, holdable: () => boolean) => (threads: ReadonlySet<string>) =>
    threadId !== undefined && threads.has(threadId) && holdable();

const acp: HandoffProtocol = {
  make: ({ snapshot, threadId }) => {
    const shim = makeAcpHandoffShim(snapshot as AcpHandoffSnapshot | undefined);
    return { ...shim, holdable: holdableForThread(threadId, shim.holdable), refuse: refuseJsonRpc };
  },
};

const codex: HandoffProtocol = {
  make: ({ snapshot }) => ({
    ...makeCodexHandoffShim(snapshot as CodexHandoffSnapshot | undefined),
    refuse: refuseJsonRpc,
  }),
};

// Claude is not handed over: see docs/internals/07_server-updates.md.
export const handoffProtocols: Record<ProcessKeeperProtocol, HandoffProtocol | undefined> = {
  acp,
  codex,
  claude: undefined,
};

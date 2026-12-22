import {
  type AcpHandoffSnapshot,
  makeAcpHandoffShim,
} from "@t3tools/provider-acp/server/handoffShim";
import type {
  HoldBlocker,
  ProcessKeeperProtocol,
} from "@t3tools/provider-core/server/ProcessKeeper";

import {
  claudeHandoffCompatible,
  type ClaudeHandoffSnapshot,
  makeClaudeHandoffShim,
  refuseClaudeControl,
} from "./claudeHandoffShim.ts";
import { type CodexHandoffSnapshot, makeCodexHandoffShim } from "./codexHandoffShim.ts";

export interface HandoffShimOutput {
  readonly toClient: ReadonlyArray<string>;
  readonly toAgent: ReadonlyArray<string>;
}

export interface HandoffLaunch {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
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
  /** The prompt uuid of the running turn awaiting join for `sessionId`, when the protocol tracks it. */
  readonly inFlightPromptUuid?: (sessionId: string) => string | undefined;
  /** Undefined when every running turn belongs to `threads` and nothing waits on this server. */
  readonly holdBlocker: (threads: ReadonlySet<string>) => HoldBlocker | undefined;
  /** The T3 threads the agent serves, as far as the shim knows. */
  readonly threadIds: () => ReadonlyArray<string>;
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
  /** False when a successor relaunches with different flags (such as Claude's `--resume`). */
  readonly matchArgs?: boolean;
  /** Checks whether a held snapshot is compatible with this server's launch. */
  readonly compatible?: (snapshot: unknown, launch: HandoffLaunch) => boolean;
  readonly make: (input: {
    /** What the previous server's shim recorded; absent for a new process. */
    readonly snapshot?: unknown;
    /** The thread the process was started for, for protocols whose traffic does not name it. */
    readonly threadId?: string | undefined;
    readonly sessionKey?: string | undefined;
    readonly launch?: HandoffLaunch | undefined;
    readonly handOffIdle?: boolean | undefined;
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
const servesThread = (
  threadId: string | undefined,
  holdBlocker: () => HoldBlocker | undefined,
): Pick<HandoffShim, "holdBlocker" | "threadIds"> => ({
  holdBlocker: (threads) =>
    threadId !== undefined && threads.has(threadId) ? holdBlocker() : "not-continued",
  threadIds: () => (threadId === undefined ? [] : [threadId]),
});

const acp: HandoffProtocol = {
  make: ({ snapshot, threadId, handOffIdle }) => {
    const shim = makeAcpHandoffShim(snapshot as AcpHandoffSnapshot | undefined, { handOffIdle });
    return { ...shim, ...servesThread(threadId, shim.holdBlocker), refuse: refuseJsonRpc };
  },
};

const codex: HandoffProtocol = {
  make: ({ snapshot }) => ({
    ...makeCodexHandoffShim(snapshot as CodexHandoffSnapshot | undefined),
    refuse: refuseJsonRpc,
  }),
};

const claude: HandoffProtocol = {
  matchArgs: false,
  compatible: claudeHandoffCompatible,
  make: ({ snapshot, threadId, sessionKey, launch }) => {
    const shim = makeClaudeHandoffShim({
      sessionKey,
      launch,
      adopted: snapshot as ClaudeHandoffSnapshot | undefined,
    });
    return {
      ...shim,
      ...servesThread(threadId, shim.holdBlocker),
      refuse: refuseClaudeControl,
    };
  },
};

export const handoffProtocols: Record<ProcessKeeperProtocol, HandoffProtocol> = {
  acp,
  codex,
  claude,
};

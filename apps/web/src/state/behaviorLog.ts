import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BehaviorLogData, BehaviorLogEvent } from "@t3tools/contracts/behaviorLog";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { WS_METHODS } from "@t3tools/contracts/rpc";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { localEnvironmentIdAtom } from "./primaryEnvironment";

// Saved in the server's local behavior log only; nothing leaves that machine.
const recordBehaviorEvent = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:behavior-log:record",
  tag: WS_METHODS.behaviorLogRecord,
});

/**
 * Saves one action the user took in the local behavior log, without waiting for it. An action on
 * a thread goes to that thread's environment, where its id joins the thread's history; any other
 * to `environmentId`, else this computer's. A record that cannot be saved is dropped quietly.
 */
export function recordBehavior(
  event: BehaviorLogEvent,
  options: {
    readonly thread?: Pick<ScopedThreadRef, "environmentId" | "threadId"> | null;
    readonly environmentId?: EnvironmentId;
    readonly data?: BehaviorLogData;
  } = {},
): void {
  const { thread, data } = options;
  const environmentId =
    thread?.environmentId ?? options.environmentId ?? appAtomRegistry.get(localEnvironmentIdAtom);
  if (environmentId === null) return;
  void runAtomCommand(
    appAtomRegistry,
    recordBehaviorEvent,
    {
      environmentId,
      input: {
        event,
        ...(thread ? { threadId: thread.threadId } : {}),
        ...(data === undefined ? {} : { data }),
      },
    },
    { reportFailure: false, reportDefect: false },
  );
}

/**
 * The Status page's card handlers, each also saving `status_page.card_acted` with its name
 * (`onPutOff` saves `put_off`). Calls between handlers inside the page are not counted.
 */
export function withCardActivity<
  Handlers extends Readonly<Record<`on${string}`, (...args: never) => unknown>>,
>(handlers: Handlers): Handlers {
  const recorded: Record<string, (...args: never) => unknown> = {};
  for (const [name, handler] of Object.entries(handlers)) {
    const action = name
      .slice(2)
      .replace(/(?!^)[A-Z]/g, (letter) => `_${letter}`)
      .toLowerCase();
    recorded[name] = (...args) => {
      recordBehavior("status_page.card_acted", { data: { action } });
      return handler(...args);
    };
  }
  return recorded as Handlers;
}

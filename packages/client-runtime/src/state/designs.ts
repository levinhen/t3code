import { WS_METHODS, type Design, type ScopedThreadRef } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { parseThreadKey, threadKey } from "./entities.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createDesignEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  // A server without designs (an older or upstream build) fails this; its threads then have none.
  const designs = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:designs",
    tag: WS_METHODS.designsSubscribe,
  });
  const threadDesign = Atom.family((key: string) => {
    const { environmentId, threadId } = parseThreadKey(key);
    return Atom.make((get): Design | null => {
      const result = get(designs({ environmentId, input: {} }));
      return AsyncResult.isSuccess(result)
        ? (result.value.designs.find((design) => design.threadId === threadId) ?? null)
        : null;
    }).pipe(Atom.withLabel(`environment-data:thread-design:${key}`));
  });
  const threadConcurrency = {
    mode: "serial",
    key: ({
      environmentId,
      input,
    }: {
      readonly environmentId: string;
      readonly input: { readonly threadId: string };
    }) => JSON.stringify([environmentId, input.threadId]),
  } as const;
  return {
    /** The design a thread makes, or null for any other thread. */
    threadDesignAtom: (ref: ScopedThreadRef) => threadDesign(threadKey(ref)),
    create: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:commands:designs:create",
      tag: WS_METHODS.designsCreate,
      concurrency: threadConcurrency,
    }),
    addStep: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:commands:designs:add-step",
      tag: WS_METHODS.designsAddStep,
      concurrency: threadConcurrency,
    }),
  };
}

import type { Design, DesignBoard } from "@t3tools/contracts/designs";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Stream from "effect/Stream";
import { AsyncResult, Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { type DesignPageDrafts, NO_DESIGN_DRAFTS, reduceDesignDrafts } from "./designDrafts.ts";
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
  const threadDesigns = Atom.family((key: string) => {
    const { environmentId, threadId } = parseThreadKey(key);
    return Atom.make((get): ReadonlyArray<Design> => {
      const result = get(designs({ environmentId, input: {} }));
      return AsyncResult.isSuccess(result)
        ? result.value.designs.filter((design) => design.threadId === threadId)
        : [];
    }).pipe(Atom.withLabel(`environment-data:thread-design:${key}`));
  });
  const board = Atom.family((key: string) => {
    const { environmentId, threadId } = parseThreadKey(key);
    return Atom.make((get): DesignBoard | null => {
      const result = get(designs({ environmentId, input: {} }));
      return AsyncResult.isSuccess(result)
        ? (result.value.boards?.find(
            (board) =>
              board.threadId === threadId ||
              board.screens.some((screen) => screen.threadId === threadId),
          ) ?? null)
        : null;
    }).pipe(Atom.withLabel(`environment-data:design-board:${key}`));
  });
  // An older server fails this one too; its pages then show once they are saved.
  const drafts = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:design-drafts",
    tag: WS_METHODS.designsDrafts,
    transform: (stream) =>
      stream.pipe(Stream.scan((): DesignPageDrafts => NO_DESIGN_DRAFTS, reduceDesignDrafts)),
  });
  const threadDrafts = Atom.family((key: string) => {
    const { environmentId, threadId } = parseThreadKey(key);
    return Atom.make((get): DesignPageDrafts => {
      const result = get(drafts({ environmentId, input: { threadId } }));
      return AsyncResult.getOrElse(result, () => NO_DESIGN_DRAFTS);
    }).pipe(Atom.withLabel(`environment-data:thread-design-drafts:${key}`));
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
    /** All designs made in a thread, newest first. */
    threadDesignsAtom: (ref: ScopedThreadRef) => threadDesigns(threadKey(ref)),
    /** The board a thread organizes, or makes one screen of; null for any other thread. */
    boardAtom: (ref: ScopedThreadRef) => board(threadKey(ref)),
    /** What the agent is writing into the design's pages, before it saves them. */
    threadDraftsAtom: (ref: ScopedThreadRef) => threadDrafts(threadKey(ref)),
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
    setAside: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:commands:designs:set-aside",
      tag: WS_METHODS.designsSetAside,
      concurrency: threadConcurrency,
    }),
  };
}

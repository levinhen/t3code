import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { createDesignEnvironmentAtoms } from "@t3tools/client-runtime/state/designs";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import type { Design, ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { serverEnvironment } from "./server";

export const designEnvironment = createDesignEnvironmentAtoms(connectionAtomRuntime);

const NO_DESIGN_ATOM = Atom.make<Design | null>(null).pipe(Atom.withLabel("web-design:none"));

const threadDesignAtom = Atom.family((key: string) =>
  Atom.make((get) => {
    const ref = parseThreadKey(key);
    return get(serverEnvironment.configValueAtom(ref.environmentId))?.environment.capabilities
      .designs === true
      ? get(designEnvironment.threadDesignAtom(ref))
      : null;
  }).pipe(Atom.withLabel(`web-thread-design:${key}`)),
);

/** Threads whose conversation the user opened over their design page. */
const conversationShownAtom = Atom.family((key: string) =>
  Atom.make(false).pipe(Atom.keepAlive, Atom.withLabel(`web-design-conversation:${key}`)),
);

/** The design a thread makes, or null. */
export function useThreadDesign(threadRef: ScopedThreadRef | null): Design | null {
  return useAtomValue(threadRef === null ? NO_DESIGN_ATOM : threadDesignAtom(threadKey(threadRef)));
}

/** The design whose page a thread shows; null while its conversation shows instead. */
export function useDesignOnScreen(threadRef: ScopedThreadRef | null): Design | null {
  const design = useThreadDesign(threadRef);
  const conversation = useAtomValue(
    conversationShownAtom(threadRef === null ? "" : threadKey(threadRef)),
  );
  return conversation ? null : design;
}

export const useShowDesignConversation = (threadRef: ScopedThreadRef) =>
  useAtomSet(conversationShownAtom(threadKey(threadRef)));

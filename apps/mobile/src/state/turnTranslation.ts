import { createTurnTranslationAtoms } from "@t3tools/client-runtime/state/turn-translation";

import { connectionAtomRuntime } from "../connection/runtime";

export const turnTranslation = createTurnTranslationAtoms(connectionAtomRuntime);

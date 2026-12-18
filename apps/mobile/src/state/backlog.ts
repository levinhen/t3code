import { createBacklogEnvironmentAtoms } from "@t3tools/client-runtime/state/backlog";

import { connectionAtomRuntime } from "../connection/runtime";
import { connectedEnvironmentIdsAtom } from "./presentation";

export const backlogEnvironment = createBacklogEnvironmentAtoms(
  connectionAtomRuntime,
  connectedEnvironmentIdsAtom,
);

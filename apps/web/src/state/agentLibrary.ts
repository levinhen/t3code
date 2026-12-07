import { createAgentLibraryEnvironmentAtoms } from "@t3tools/client-runtime/state/agent-library";

import { connectionAtomRuntime } from "../connection/runtime";

export const agentLibraryEnvironment = createAgentLibraryEnvironmentAtoms(connectionAtomRuntime);

import { createDesignVersionEnvironmentAtoms } from "@t3tools/client-runtime/state/designVersions";

import { connectionAtomRuntime } from "../connection/runtime";

export const designVersionEnvironment = createDesignVersionEnvironmentAtoms(connectionAtomRuntime);

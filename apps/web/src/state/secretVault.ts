import { createSecretVaultEnvironmentAtoms } from "@t3tools/client-runtime/state/secret-vault";

import { connectionAtomRuntime } from "../connection/runtime";

export const secretVaultEnvironment = createSecretVaultEnvironmentAtoms(connectionAtomRuntime);

import { WS_METHODS } from "@t3tools/contracts/rpc";
import { resolveWorkspaceFilePath } from "@t3tools/shared/path";
import * as Effect from "effect/Effect";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { projectFileWriteRevision } from "./projectCommands.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createDesignVersionEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    /** Reading a file's versions also saves the contents it holds now. */
    versions: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:design-versions",
      tag: WS_METHODS.designVersionsSync,
      staleTimeMs: 0,
    }),
    apply: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:commands:design-versions:apply",
      tag: WS_METHODS.designVersionsApply,
      concurrency: {
        mode: "serial",
        key: ({ environmentId, input }) =>
          JSON.stringify([environmentId, input.cwd, input.relativePath]),
      },
      onSuccess: ({ environmentId, input }, registry, result) =>
        Effect.sync(() => {
          let directory = input.cwd;
          for (const segment of result.relativePath.split("/")) {
            const revision = projectFileWriteRevision(environmentId, directory);
            if (registry.getNodes().has(revision)) registry.update(revision, (count) => count + 1);
            directory = resolveWorkspaceFilePath(segment, directory);
          }
        }),
    }),
  };
}

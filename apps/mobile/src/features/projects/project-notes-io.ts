import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  executeAtomQuery,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { AtomRegistry } from "effect/reactivity";
import { getMessages, msg } from "gt-react-native";

import { projectEnvironment } from "../../state/projects";
import { ENVIRONMENT_REQUEST_INTERRUPTED } from "../../state/query";
import { type ProjectNotesIo, splitProjectNotesPath } from "./project-notes-session";

const QUIET = { reportFailure: false, reportDefect: false } as const;

async function failure(
  result: Extract<AtomCommandResult<unknown, unknown>, { readonly _tag: "Failure" }>,
): Promise<Error> {
  const m = await getMessages();
  if (isAtomCommandInterrupted(result)) return new Error(m(ENVIRONMENT_REQUEST_INTERRUPTED));
  const error = squashAtomCommandFailure(result);
  return new Error(errorDisplayMessage(error, m) ?? m(msg("An error occurred.")));
}

/** The project's notes file on its server, made on first use. */
export function createProjectNotesIo(
  registry: AtomRegistry.AtomRegistry,
  project: { readonly environmentId: EnvironmentId; readonly projectId: ProjectId },
): ProjectNotesIo {
  const { environmentId } = project;
  let file: ReturnType<typeof splitProjectNotesPath> | null = null;
  const locate = async () => {
    if (file !== null) return file;
    const result = await runAtomCommand(
      registry,
      projectEnvironment.ensureNotes,
      { environmentId, input: { projectId: project.projectId } },
      { label: "project notes open", ...QUIET },
    );
    if (result._tag === "Failure") throw await failure(result);
    file = splitProjectNotesPath(result.value.path);
    return file;
  };
  return {
    read: async () => {
      const input = await locate();
      const result = await executeAtomQuery(
        registry,
        projectEnvironment.readFile({ environmentId, input }),
        // Every read decides whether a save would overwrite someone else's change.
        { label: "project notes read", refresh: true, ...QUIET },
      );
      if (result._tag === "Failure") throw await failure(result);
      return {
        contents: result.value.contents,
        locked: result.value.truncated ? "too-large" : result.value.readOnly ? "read-only" : null,
      };
    },
    write: async (contents) => {
      const input = await locate();
      const result = await runAtomCommand(
        registry,
        projectEnvironment.writeFile,
        { environmentId, input: { ...input, contents } },
        { label: "project notes save", ...QUIET },
      );
      if (result._tag === "Failure") throw await failure(result);
    },
  };
}

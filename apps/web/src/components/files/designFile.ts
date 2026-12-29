import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  executeAtomQuery,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { type DesignVersionsApplyInput, DesignVersionsError } from "@t3tools/contracts/designVersions";
import { resolveWorkspaceFilePath } from "@t3tools/shared/path";
import * as Schema from "effect/Schema";
import { getMessages, msg } from "gt-react";

import { toastManager } from "~/components/ui/toast";
import type { MessageResolver } from "~/i18n/messages";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { designVersionEnvironment } from "~/state/designVersions";
import { projectEnvironment } from "~/state/projects";

import type { FileSaveTarget } from "./fileSaveSessions";
import { createHtmlTweakEdits } from "./htmlTweakEdits";
import {
  confirmProjectFileQueryData,
  getProjectFileQueryAtom,
  getUnsavedProjectFile,
  setProjectFileQueryData,
} from "./projectFilesQueryState";

const isDesignVersionsError = Schema.is(DesignVersionsError);

function failureMessage(error: unknown, m: MessageResolver): string {
  if (!isDesignVersionsError(error)) {
    return thrownErrorMessage(error, m) ?? m(msg("Please try again."));
  }
  switch (error.reason) {
    case "too-large":
      return m(msg("Versions and variants work for pages up to 1 MB."));
    case "missing":
      return m(msg("It is no longer there."));
    default:
      return m(msg("Please try again."));
  }
}

function reportSaveFailure(
  { relativePath }: FileSaveTarget,
  result: AtomCommandResult<unknown, unknown>,
) {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
  void getMessages().then((m) =>
    toastManager.add({
      id: `design-file-save:${relativePath}`,
      type: "error",
      title: m(msg("Could not save file")),
      description: failureMessage(squashAtomCommandFailure(result), m),
    }),
  );
}

function showSavedContents(target: FileSaveTarget, contents: string) {
  const { environmentId, cwd, relativePath } = target;
  setProjectFileQueryData(environmentId, cwd, relativePath, contents, contents);
  confirmProjectFileQueryData(environmentId, cwd, relativePath, contents);
}

export const tweakEdits = createHtmlTweakEdits({
  registry: appAtomRegistry,
  debounceMs: 300,
  read: async (target) => {
    const { environmentId, cwd, relativePath } = target;
    const unsaved = getUnsavedProjectFile(environmentId, cwd, relativePath);
    if (unsaved !== null) return unsaved.data.contents;
    const result = await executeAtomQuery(
      appAtomRegistry,
      getProjectFileQueryAtom(environmentId, cwd, relativePath),
      { label: "html-tweaks:read", refresh: true },
    );
    if (result._tag === "Success") return result.value.contents;
    reportSaveFailure(target, result);
    return null;
  },
  write: async (target, contents) => {
    const { environmentId, cwd, relativePath } = target;
    const result = await runAtomCommand(appAtomRegistry, projectEnvironment.writeFile, {
      environmentId,
      input: { cwd, relativePath, contents },
    });
    if (result._tag === "Success") {
      showSavedContents(target, contents);
      return true;
    }
    reportSaveFailure(target, result);
    return false;
  },
});

/** Writes a saved version or a variant to the page. What the page held stays among its versions. */
export async function applyDesign(
  target: FileSaveTarget,
  source: DesignVersionsApplyInput["source"],
): Promise<boolean> {
  const { environmentId, cwd, relativePath } = target;
  await tweakEdits.flush(target);
  if (source._tag === "Variant") {
    await tweakEdits.flush({ environmentId, cwd, relativePath: source.relativePath });
  }
  const result = await runAtomCommand(appAtomRegistry, designVersionEnvironment.apply, {
    environmentId,
    input: { cwd, relativePath, source },
  });
  if (result._tag === "Failure") {
    reportSaveFailure(target, result);
    return false;
  }
  showSavedContents(target, result.value.contents);
  void runAtomCommand(appAtomRegistry, projectEnvironment.invalidateFileMetadata, {
    environmentId,
    input: { paths: [resolveWorkspaceFilePath(relativePath, cwd)] },
  });
  return true;
}

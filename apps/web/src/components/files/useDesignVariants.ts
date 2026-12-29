import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react";
import { revisionedQuery } from "@t3tools/client-runtime/state/revisionedQuery";
import type { ProjectListEntriesResult } from "@t3tools/contracts/project";
import { htmlDesignVariant, htmlDesignVariantsOf } from "@t3tools/shared/htmlDesignVariants";
import { AsyncResult, Atom } from "effect/reactivity";

import { projectEnvironment } from "~/state/projects";

import type { FileSaveTarget } from "./fileSaveSessions";

const NO_ENTRIES_ATOM = Atom.make(AsyncResult.initial<ProjectListEntriesResult, never>(false));

/** Whether a page's variants show side by side; null until the user chooses. */
const compareChoices = Atom.family((key: string) =>
  Atom.make<boolean | null>(null).pipe(
    Atom.keepAlive,
    Atom.withLabel(`design-variants-compare:${key}`),
  ),
);

/**
 * The variants of the page `target` is, or is one of. Opening a variant compares them at first;
 * opening the page shows the page. `target` is null for anything but a workspace HTML file.
 */
export function useDesignVariants(target: FileSaveTarget | null, revision: string | null) {
  const path = target?.relativePath ?? "";
  const entriesAtom =
    target === null
      ? NO_ENTRIES_ATOM
      : projectEnvironment.listEntries({
          environmentId: target.environmentId,
          input: {
            cwd: target.cwd,
            directoryPath: path.slice(0, Math.max(0, path.lastIndexOf("/"))),
          },
        });
  const entries = useAtomValue(
    revisionedQuery(entriesAtom, target === null ? undefined : revision),
  );
  const refresh = useAtomRefresh(entriesAtom);
  const ownVariant = htmlDesignVariant(path);
  const page = ownVariant?.page ?? path;
  const compareAtom = compareChoices(
    JSON.stringify([target?.environmentId ?? null, target?.cwd ?? null, page]),
  );
  const choice = useAtomValue(compareAtom);
  const setCompare = useAtomSet(compareAtom);
  const listing = AsyncResult.getOrElse(entries, () => null);
  const variants =
    target === null || listing === null
      ? []
      : htmlDesignVariantsOf(
          path,
          listing.entries.flatMap((entry) => (entry.kind === "file" ? [entry.path] : [])),
        );
  const comparable = variants.length > 1;
  return {
    page,
    variants,
    comparable,
    compare: comparable && (choice ?? ownVariant !== null),
    /** A variant waits for its siblings, or it would load alone and then again beside them. */
    isPending: target !== null && ownVariant !== null && entries._tag === "Initial",
    setCompare,
    refresh,
  };
}

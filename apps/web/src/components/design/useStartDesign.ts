import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { Design } from "@t3tools/contracts/designs";
import { designFolderName, designTitle } from "@t3tools/shared/designStudio";

import { designEnvironment } from "~/state/designs";
import { useAtomCommand } from "~/state/use-atom-command";

export type StartDesignInThread = (input: {
  readonly threadId: ThreadId;
  readonly brief: string;
}) => Promise<AtomCommandResult<Design, unknown>>;

/**
 * Prepares a design folder in `threadId` before `/design` sends its turn there, so the current
 * thread (or promoted draft) keeps its conversation and workspace and opens its design canvas.
 */
export function useStartDesign(input: {
  readonly environmentId: EnvironmentId | null;
}): StartDesignInThread | undefined {
  const createDesign = useAtomCommand(designEnvironment.create, { reportFailure: false });
  const { environmentId } = input;
  if (environmentId === null) return undefined;
  return ({ threadId, brief }) => {
    const title = designTitle(brief);
    return createDesign({
      environmentId,
      input: {
        threadId,
        name: designFolderName(brief),
        ...(title === "" ? {} : { title }),
        originThreadId: null,
      },
    });
  };
}

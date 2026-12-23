import { designPagePath } from "@t3tools/shared/designStudio";
import { resolvePathLinkTarget } from "@t3tools/shared/fileLinks";

import { WorkspaceBrowserPreview } from "../files/FilePreviewPanel";
import type { DesignThread } from "./useDesignThread";

/** One of the design's pages, live. */
export function DesignPreview(props: {
  readonly thread: DesignThread;
  readonly path: string;
  readonly title: string;
}) {
  const { threadRef, cwd, mutationId, design, pageReloads } = props.thread;
  return (
    <WorkspaceBrowserPreview
      environmentId={threadRef.environmentId}
      threadRef={threadRef}
      draft={false}
      absolutePath={resolvePathLinkTarget(props.path, cwd)}
      workspaceRoot={cwd}
      title={props.title}
      workspaceMutationId={mutationId}
      refreshRevision={props.path === designPagePath(design) ? pageReloads : 0}
    />
  );
}

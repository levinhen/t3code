import { resolvePathLinkTarget } from "@t3tools/shared/fileLinks";

import { ScaledPage } from "../files/DesignVariants";
import { WorkspaceBrowserPreview } from "../files/FilePreviewPanel";
import type { DesignThread } from "./useDesignThread";

/** One of the design's pages, live. It fills a flex column. */
export function DesignPreview(props: {
  readonly thread: DesignThread;
  readonly path: string;
  readonly title: string;
}) {
  const { threadRef, cwd, mutationId } = props.thread;
  return (
    <WorkspaceBrowserPreview
      environmentId={threadRef.environmentId}
      threadRef={threadRef}
      draft={false}
      absolutePath={resolvePathLinkTarget(props.path, cwd)}
      workspaceRoot={cwd}
      title={props.title}
      workspaceMutationId={mutationId}
    />
  );
}

/** The same page laid out for a desktop, or for a phone, and shrunk to fit. */
export function ScaledDesignPreview(
  props: Parameters<typeof DesignPreview>[0] & { readonly pageWidth?: number },
) {
  const { pageWidth, ...preview } = props;
  return (
    <ScaledPage {...(pageWidth === undefined ? {} : { pageWidth })}>
      <DesignPreview {...preview} />
    </ScaledPage>
  );
}

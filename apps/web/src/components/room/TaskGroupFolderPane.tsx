import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ArrowLeftIcon, FolderOpenIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { useRemoteOpenResolution } from "~/remoteOpen";
import { serverEnvironment } from "~/state/server";
import { shellEnvironment } from "~/state/shell";
import { useAtomCommand } from "~/state/use-atom-command";
import ChatMarkdown from "../ChatMarkdown";
import FileBrowserPanel from "../files/FileBrowserPanel";
import { useProjectFileQuery } from "../files/projectFilesQueryState";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";

const MARKDOWN_FILE = /\.(md|markdown|mdx)$/i;

/** The task group's shared folder beside the room: the notes its agents keep there, read-only. */
export function TaskGroupFolderPane(props: {
  readonly environmentId: EnvironmentId;
  readonly folder: string;
  readonly onClose: () => void;
}) {
  const { environmentId, folder } = props;
  const gt = useGT();
  const [openPath, setOpenPath] = useState<string | null>(null);
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const remoteOpen = useRemoteOpenResolution(environmentId);
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  // The file manager opens on the server's host, so only offer it when that is this machine.
  const canReveal =
    remoteOpen.isResolved &&
    remoteOpen.state.mode === "local-exec" &&
    config?.availableEditors.includes("file-manager") === true;
  const reveal = () =>
    void openInEditor({ environmentId, input: { cwd: folder, editor: "file-manager" } }).then(
      (result) => {
        if (result._tag !== "Failure") return;
        toastManager.add({
          type: "error",
          title: gt("Could not open the shared folder"),
          description: folder,
        });
      },
    );
  return (
    <aside
      className="hidden w-[min(26rem,40%)] shrink-0 flex-col border-s bg-background lg:flex"
      aria-label={gt("Shared folder")}
    >
      <div className="flex h-(--workspace-header-height,3rem) shrink-0 items-center gap-2 border-b px-3">
        {openPath === null ? null : (
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt("Back to the shared folder")}
            onClick={() => setOpenPath(null)}
          >
            <ArrowLeftIcon aria-hidden />
          </Button>
        )}
        <span className="min-w-0 flex-1 truncate text-sm font-medium">
          {openPath === null
            ? gt("Shared folder")
            : openPath.startsWith(folder)
              ? openPath.slice(folder.length).replace(/^[\\/]+/, "")
              : openPath}
        </span>
        {canReveal ? (
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt("Open in file manager")}
            onClick={reveal}
          >
            <FolderOpenIcon aria-hidden />
          </Button>
        ) : null}
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt("Close the shared folder")}
          onClick={props.onClose}
        >
          <XIcon aria-hidden />
        </Button>
      </div>
      {openPath === null ? (
        <FileBrowserPanel
          environmentId={environmentId}
          cwd={folder}
          projectName={gt("Shared folder")}
          hostFolder
          selectedPath={null}
          selectedPathRevealId={0}
          onOpenFile={setOpenPath}
          workspaceMutationId={null}
        />
      ) : (
        <SharedFile environmentId={environmentId} folder={folder} path={openPath} />
      )}
    </aside>
  );
}

function SharedFile(props: {
  readonly environmentId: EnvironmentId;
  readonly folder: string;
  readonly path: string;
}) {
  const file = useProjectFileQuery(props.environmentId, props.folder, props.path);
  if (file.error !== null) {
    return <p className="p-4 text-sm text-muted-foreground">{file.error}</p>;
  }
  if (file.data === null) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <Spinner />
      </div>
    );
  }
  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="px-4 py-3">
        {MARKDOWN_FILE.test(props.path) ? (
          <ChatMarkdown
            text={file.data.contents}
            cwd={props.folder}
            environmentId={props.environmentId}
          />
        ) : (
          <pre className="font-mono text-xs break-words whitespace-pre-wrap">
            {file.data.contents}
          </pre>
        )}
        {file.data.truncated ? (
          <p className="mt-3 text-xs text-muted-foreground">
            <T>Only the start of this file is shown.</T>
          </p>
        ) : null}
      </div>
    </ScrollArea>
  );
}

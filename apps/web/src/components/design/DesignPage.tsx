import type { Design, ScopedThreadRef } from "@t3tools/contracts";
import { designPagePath, designProgress } from "@t3tools/shared/designStudio";
import { T, useGT } from "gt-react";
import { Maximize2Icon, MessageSquareTextIcon, PencilRulerIcon } from "lucide-react";
import { lazy, Suspense, useState } from "react";

import { isElectron } from "~/env";
import { cn } from "~/lib/utils";
import { useShowDesignConversation } from "~/state/designs";
import { textDirection } from "~/textDirection";

import { DesignVersionsMenu } from "../files/DesignVersionsMenu";
import { SidebarChromeFooter } from "../sidebar/SidebarChrome";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useSidebar, useSidebarSetAside } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { DesignConversation } from "./DesignConversation";
import { useDesignSelection } from "./useDesignSelection";
import { type DesignThread, useDesignFile, useDesignThread } from "./useDesignThread";

// Only the canvas loads on demand. The chat must not sit under a Suspense boundary that is still
// loading: React delays the first reveal, and Tiptap destroys an editor not mounted at once.
const DesignCanvas = lazy(() => import("./DesignCanvas"));
const DesignHandoff = lazy(() => import("./DesignHandoff"));

/**
 * A design thread's own screen: its conversation, and beside it a canvas with the brief, every
 * round and the page. The conversation's composer is the one input, and everything on the canvas
 * comes from the design's files and recorded steps.
 */
export function DesignPage(props: {
  readonly threadRef: ScopedThreadRef;
  readonly design: Design;
}) {
  const thread = useDesignThread(props.threadRef, props.design);
  useSidebarSetAside();
  return thread === null ? (
    <div className="flex flex-1 items-center justify-center bg-background text-muted-foreground">
      <Spinner size="lg" />
    </div>
  ) : (
    <LoadedDesignPage thread={thread} />
  );
}

function LoadedDesignPage({ thread }: { readonly thread: DesignThread }) {
  const { design, shell, threadRef } = thread;
  const gt = useGT();
  const showFullConversation = useShowDesignConversation(threadRef);
  const { isMobile, open: listShown } = useSidebar();
  const { picked } = designProgress(design.steps);
  /** Which half a narrow page shows. */
  const [narrowPane, setNarrowPane] = useState<"canvas" | "conversation">("canvas");
  const [handingOff, setHandingOff] = useState(false);
  const selection = useDesignSelection(thread);
  return (
    <div className="@container/design flex min-h-0 min-w-0 flex-1 flex-col bg-background">
      <WorkspacePageHeader electron={isElectron} className="border-b">
        <div className="flex min-w-0 flex-1 items-center gap-1">
          <h1 className="min-w-0 truncate text-sm font-medium" dir={textDirection(shell.title)}>
            {shell.title}
          </h1>
          <SharedTooltipTrigger
            label={gt`Open the full conversation`}
            side="bottom"
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                className="shrink-0 [-webkit-app-region:no-drag]"
                aria-label={gt`Open the full conversation`}
                onClick={() => showFullConversation(true)}
              />
            }
          >
            <Maximize2Icon />
          </SharedTooltipTrigger>
        </div>
        <div className="flex shrink-0 items-center gap-1 empty:hidden [-webkit-app-region:no-drag]">
          {picked === null ? null : (
            <>
              <DesignPageVersions thread={thread} />
              <Button
                size="xs"
                disabled={thread.agent.type === "working"}
                onClick={() => setHandingOff(true)}
              >
                <T context="button: gives the finished design to an agent that builds it">
                  Have an agent build it
                </T>
              </Button>
            </>
          )}
          <Button
            size="xs"
            variant="outline"
            className="@4xl/design:hidden"
            onClick={() => setNarrowPane(narrowPane === "canvas" ? "conversation" : "canvas")}
          >
            {narrowPane === "canvas" ? <MessageSquareTextIcon /> : <PencilRulerIcon />}
            <span className="max-sm:sr-only">
              {narrowPane === "canvas" ? (
                <T context="button: shows the thread behind a design page">Conversation</T>
              ) : (
                <T context="button: opens the step-by-step design page of this thread">
                  Design page
                </T>
              )}
            </span>
          </Button>
        </div>
      </WorkspacePageHeader>
      <div className="flex min-h-0 flex-1 flex-col @4xl/design:grid @4xl/design:grid-cols-[clamp(20rem,30%,28rem)_minmax(0,1fr)] @4xl/design:grid-rows-[minmax(0,1fr)_auto]">
        <section
          aria-label={gt`Conversation`}
          className={cn(
            "flex min-h-0 min-w-0 flex-1 flex-col @4xl/design:border-r @4xl/design:border-border/60",
            narrowPane === "canvas" && "@max-4xl/design:hidden",
          )}
        >
          <DesignConversation threadRef={threadRef} composer={selection.composer} />
        </section>
        <div
          className={cn(
            "flex min-h-0 min-w-0 flex-1 flex-col @4xl/design:row-span-2",
            narrowPane === "conversation" && "@max-4xl/design:hidden",
          )}
        >
          <Suspense>
            <DesignCanvas
              thread={thread}
              selection={selection}
              onShowConversation={() => setNarrowPane("conversation")}
            />
          </Suspense>
        </div>
        {/* The list is out of the way here, but what it says about waiting threads is not. */}
        {isMobile || listShown ? null : (
          <div className="shrink-0 border-t border-border/60 @4xl/design:col-start-1 @4xl/design:row-start-2 @4xl/design:border-t-0 @4xl/design:border-r">
            <SidebarChromeFooter isElectron={isElectron} />
          </div>
        )}
      </div>
      {handingOff ? (
        <Suspense>
          <DesignHandoff thread={thread} onClose={() => setHandingOff(false)} />
        </Suspense>
      ) : null}
    </div>
  );
}

function DesignPageVersions({ thread }: { readonly thread: DesignThread }) {
  const path = designPagePath(thread.design);
  const file = useDesignFile(thread, path);
  if (file.contents === null || !thread.canWrite) return null;
  return (
    <DesignVersionsMenu
      target={{
        environmentId: thread.threadRef.environmentId,
        cwd: thread.cwd,
        relativePath: path,
      }}
      contents={file.contents}
      onApplied={thread.reloadPage}
    />
  );
}

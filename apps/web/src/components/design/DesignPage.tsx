import type { Design, ScopedThreadRef } from "@t3tools/contracts";
import {
  DESIGN_STAGES,
  type DesignStage,
  designPagePath,
  designProgress,
} from "@t3tools/shared/designStudio";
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

// Only the step loads on demand. The chat must not sit under a Suspense boundary that is still
// loading: React delays the first reveal, and Tiptap destroys an editor not mounted at once.
const DesignStepContent = lazy(() => import("./DesignStepContent"));

/**
 * A design thread's own screen: its conversation, and beside it the brief, directions, refine and
 * hand-off steps. The conversation's composer is the page's one input, and everything the steps
 * show comes from the design's files and recorded steps.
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
  const progress = designProgress(design.steps);
  // The user's own way back or ahead, until the next step decides again.
  const [opened, setOpened] = useState<{ readonly steps: number; readonly stage: DesignStage }>();
  /** Which half a narrow page shows. */
  const [narrowPane, setNarrowPane] = useState<"page" | "conversation">("page");
  const stage = opened?.steps === design.steps.length ? opened.stage : progress.stage;
  const selection = useDesignSelection(thread, stage);
  const open = (next: DesignStage) => {
    selection.clearParts();
    setOpened({ steps: design.steps.length, stage: next });
  };
  const names: Record<DesignStage, string> = {
    brief: gt({ context: "design step: what the page is for" })`Brief`,
    directions: gt({ context: "design step: variants to choose from" })`Directions`,
    refine: gt({ context: "design step: adjusting the chosen page" })`Refine`,
    handoff: gt({ context: "design step: giving the page to a thread that builds it" })`Hand off`,
  };
  const reached = DESIGN_STAGES.indexOf(progress.reached);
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
        <nav
          aria-label={gt`Design steps`}
          className="flex min-w-0 shrink-0 items-center gap-0.5 [-webkit-app-region:no-drag]"
        >
          {DESIGN_STAGES.map((value, index) => (
            <Button
              key={value}
              size="xs"
              variant={stage === value ? "secondary" : "ghost-muted"}
              aria-current={stage === value ? "step" : undefined}
              aria-label={`${index + 1} ${names[value]}`}
              disabled={index > reached}
              onClick={() => {
                open(value);
                setNarrowPane("page");
              }}
            >
              <span className="tabular-nums">{index + 1}</span>
              <span className="max-sm:hidden">{names[value]}</span>
            </Button>
          ))}
        </nav>
        <div className="flex shrink-0 items-center gap-1 empty:hidden [-webkit-app-region:no-drag]">
          {stage === "refine" ? <DesignPageVersions thread={thread} /> : null}
          <Button
            size="xs"
            variant="outline"
            className="@4xl/design:hidden"
            onClick={() => setNarrowPane(narrowPane === "page" ? "conversation" : "page")}
          >
            {narrowPane === "page" ? <MessageSquareTextIcon /> : <PencilRulerIcon />}
            <span className="max-sm:sr-only">
              {narrowPane === "page" ? (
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
            narrowPane === "page" && "@max-4xl/design:hidden",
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
            <DesignStepContent
              thread={thread}
              selection={selection}
              stage={stage}
              onOpen={open}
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
      onApplied={file.refresh}
    />
  );
}

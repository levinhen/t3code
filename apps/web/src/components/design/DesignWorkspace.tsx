import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { designPagePath } from "@t3tools/shared/designStudio";
import { T, useGT } from "gt-react";
import {
  ChevronDownIcon,
  Maximize2Icon,
  MessageSquareTextIcon,
  PencilRulerIcon,
} from "lucide-react";
import { type ReactNode, Suspense, useState } from "react";

import { isElectron } from "~/env";
import { cn } from "~/lib/utils";
import {
  canvasOf,
  useThreadCanvases,
  isDesignSidebarOpen,
  setDesignSidebarOpen,
  useShowDesignConversation,
} from "~/state/designs";
import { textDirection } from "~/textDirection";

import { DesignVersionsMenu } from "../files/DesignVersionsMenu";
import { SidebarChromeFooter } from "../sidebar/SidebarChrome";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useSidebar, useSidebarSetAside } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import type { DesignComposer } from "./designComposer";
import { DesignConversation } from "./DesignConversation";
import { useDesignFile, type DesignThread } from "./useDesignThread";

export function DesignLoading() {
  return (
    <div className="flex flex-1 items-center justify-center bg-background text-muted-foreground">
      <Spinner size="lg" />
    </div>
  );
}

/**
 * A thread's conversation beside its design's canvas. The conversation's composer is the one input,
 * and everything on the canvas comes from the design's files and recorded steps.
 */
export function DesignWorkspace(props: {
  readonly threadRef: ScopedThreadRef;
  readonly title: string;
  /** For the design as a whole, in the title bar. */
  readonly actions: ReactNode;
  readonly composer: DesignComposer;
  /** `showConversation` turns to it where only one of the two fits. */
  readonly renderCanvas: (showConversation: () => void) => ReactNode;
}) {
  const { threadRef, title } = props;
  const gt = useGT();
  const canvases = useThreadCanvases(threadRef);
  const showFullConversation = useShowDesignConversation(threadRef);
  useSidebarSetAside({
    key: scopedThreadKey(threadRef),
    readOpen: () => isDesignSidebarOpen(threadRef),
    onOpenChange: (open) => setDesignSidebarOpen(threadRef, open),
  });
  const { isMobile, open: listShown } = useSidebar();
  /** Which half a narrow page shows. */
  const [narrowPane, setNarrowPane] = useState<"canvas" | "conversation">("canvas");
  return (
    <div className="@container/design flex min-h-0 min-w-0 flex-1 flex-col bg-background">
      <WorkspacePageHeader electron={isElectron} className="border-b">
        <div className="flex min-w-0 flex-1 items-center gap-1">
          <h1 className="min-w-0 truncate text-sm font-medium" dir={textDirection(title)}>
            {title}
          </h1>
          {canvases.length > 1 ? (
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt`Switch design`}
                    className="shrink-0 [-webkit-app-region:no-drag]"
                  />
                }
              >
                <ChevronDownIcon />
              </MenuTrigger>
              <MenuPopup align="start" className="max-w-xs">
                {canvases.map(canvasOf).map(({ folder, title: name }) => (
                  <MenuItem key={folder} onClick={() => showFullConversation(false, folder)}>
                    <span className="flex min-w-0 flex-col">
                      {name ? (
                        <span className="truncate" dir="auto">
                          {name}
                        </span>
                      ) : null}
                      <span className="truncate text-xs text-muted-foreground" dir="ltr">
                        {folder}
                      </span>
                    </span>
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
          ) : null}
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
          {props.actions}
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
          <DesignConversation threadRef={threadRef} composer={props.composer} />
        </section>
        <div
          className={cn(
            "flex min-h-0 min-w-0 flex-1 flex-col @4xl/design:row-span-2",
            narrowPane === "conversation" && "@max-4xl/design:hidden",
          )}
        >
          <Suspense>{props.renderCanvas(() => setNarrowPane("conversation"))}</Suspense>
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

/** Versions of the page, to go back to. */
export function DesignPageVersions({ thread }: { readonly thread: DesignThread }) {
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

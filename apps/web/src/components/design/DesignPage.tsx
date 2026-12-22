import type { Design, ScopedThreadRef } from "@t3tools/contracts";
import {
  DESIGN_STAGES,
  type DesignStage,
  designPagePath,
  designProgress,
} from "@t3tools/shared/designStudio";
import { T, useGT } from "gt-react";
import { MessageSquareTextIcon } from "lucide-react";
import { useState } from "react";

import { isElectron } from "~/env";
import { useShowDesignConversation } from "~/state/designs";
import { textDirection } from "~/textDirection";

import { ThreadVisitWatermark } from "../chat/ThreadVisitWatermark";
import { DesignVersionsMenu } from "../files/DesignVersionsMenu";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { DesignBrief } from "./DesignBrief";
import { DesignDirections } from "./DesignDirections";
import { DesignHandoff } from "./DesignHandoff";
import { DesignRefine } from "./DesignRefine";
import { type DesignThread, useDesignFile, useDesignThread } from "./useDesignThread";

/**
 * A design thread's own screen: brief, directions, refine, hand off. Its buttons send the thread
 * the next message, and everything it shows comes from the design's files and recorded steps.
 */
export default function DesignPage(props: {
  readonly threadRef: ScopedThreadRef;
  readonly design: Design;
}) {
  const { threadRef, design } = props;
  const gt = useGT();
  const thread = useDesignThread(threadRef, design);
  const showConversation = useShowDesignConversation(threadRef);
  const progress = designProgress(design.steps);
  // The user's own way back or ahead, until the next step decides again.
  const [opened, setOpened] = useState<{ readonly steps: number; readonly stage: DesignStage }>();
  const stage = opened?.steps === design.steps.length ? opened.stage : progress.stage;
  const open = (next: DesignStage) => setOpened({ steps: design.steps.length, stage: next });
  const onShowConversation = () => showConversation(true);
  const names: Record<DesignStage, string> = {
    brief: gt({ context: "design step: what the page is for" })`Brief`,
    directions: gt({ context: "design step: variants to choose from" })`Directions`,
    refine: gt({ context: "design step: adjusting the chosen page" })`Refine`,
    handoff: gt({ context: "design step: giving the page to a thread that builds it" })`Hand off`,
  };
  const reached = DESIGN_STAGES.indexOf(progress.reached);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
      <ThreadVisitWatermark threadRef={threadRef} />
      <WorkspacePageHeader electron={isElectron} className="border-b">
        <h1
          className="min-w-0 flex-1 truncate text-sm font-medium"
          dir={textDirection(thread?.shell.title ?? "")}
        >
          {thread?.shell.title}
        </h1>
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
              onClick={() => open(value)}
            >
              <span className="tabular-nums">{index + 1}</span>
              <span className="max-sm:hidden">{names[value]}</span>
            </Button>
          ))}
        </nav>
        <div className="flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
          {thread !== null && stage === "refine" ? <DesignPageVersions thread={thread} /> : null}
          <Button size="xs" variant="outline" onClick={onShowConversation}>
            <MessageSquareTextIcon />
            <span className="max-sm:sr-only">
              <T context="button: shows the thread behind a design page">Conversation</T>
            </span>
          </Button>
        </div>
      </WorkspacePageHeader>
      {thread === null ? (
        <div className="flex flex-1 items-center justify-center text-muted-foreground">
          <Spinner size="lg" />
        </div>
      ) : stage === "brief" ? (
        <DesignBrief thread={thread} onShowConversation={onShowConversation} />
      ) : stage === "directions" ? (
        <DesignDirections
          thread={thread}
          onShowConversation={onShowConversation}
          onContinue={() => open("refine")}
        />
      ) : stage === "refine" ? (
        <DesignRefine
          thread={thread}
          onShowConversation={onShowConversation}
          onHandOff={() => open("handoff")}
        />
      ) : (
        <DesignHandoff thread={thread} onBack={() => open("refine")} />
      )}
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

import { useAtom } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { Design, DesignBoard } from "@t3tools/contracts/designs";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { designProgress, designSpreadMessage } from "@t3tools/shared/designStudio";
import { T, useMessages } from "gt-react";
import { lazy, Suspense, useState } from "react";

import { designSendAtom, useBoardDesigns, useBoardWorking } from "~/state/designs";
import { useProject, useQuietThreadShell } from "~/state/entities";
import { useEnvironmentScope } from "~/state/session";

import { useOpenThreadFamily } from "../ThreadRouteView";
import { Button } from "../ui/button";
import { DesignLoading, DesignPageVersions, DesignWorkspace } from "./DesignWorkspace";
import { useDesignSelection } from "./useDesignSelection";
import { designAgentState, useDesignThread, useSendDesignMessage } from "./useDesignThread";

const DesignBoardCanvas = lazy(() => import("./DesignBoardCanvas"));
const DesignBoardHandoff = lazy(() => import("./DesignBoardHandoff"));

/** The thread that organizes a set of screens, with all of them on its canvas. */
export function DesignBoardPage(props: {
  readonly threadRef: ScopedThreadRef;
  readonly board: DesignBoard;
}) {
  // The thread list leaves out subs that are done, and their screens need them.
  useOpenThreadFamily(props.threadRef, true);
  const organizer = useQuietThreadShell(props.threadRef);
  const project = useProject(
    organizer === null ? null : scopeProjectRef(organizer.environmentId, organizer.projectId),
  );
  const cwd = organizer?.worktreePath ?? project?.workspaceRoot ?? null;
  return organizer === null || cwd === null ? (
    <DesignLoading />
  ) : (
    <LoadedBoardPage {...props} organizer={organizer} cwd={cwd} />
  );
}

function LoadedBoardPage(props: {
  readonly threadRef: ScopedThreadRef;
  readonly board: DesignBoard;
  readonly organizer: EnvironmentThreadShell;
  readonly cwd: string;
}) {
  const { threadRef, board, organizer, cwd } = props;
  const { environmentId } = organizer;
  const m = useMessages();
  const designs = useBoardDesigns(threadRef);
  const working = useBoardWorking(threadRef);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const send = useSendDesignMessage();
  const [sent, setSent] = useAtom(designSendAtom(threadKey(threadRef)));
  const organizerState = designAgentState(organizer, sent, m);
  const [handingOff, setHandingOff] = useState(false);
  /** The sub whose screen the user works on. */
  const [currentId, setCurrentId] = useState<Design["threadId"] | null>(null);
  const index = designs.findIndex((design) => design !== null && design.threadId === currentId);
  const screen = board.screens[index];
  const thread = useDesignThread(
    environmentId,
    designs[index] ?? null,
    screen === undefined ? null : { screen, organizer },
  );
  const selection = useDesignSelection(thread);
  const lead = designs[board.screens.findIndex(({ name }) => name === board.lead)];
  const started = board.screens.every(({ threadId }) => threadId !== null);
  const looksChosen =
    board.lead === null || (lead != null && designProgress(lead.steps).picked !== null);
  const spread = async () => {
    setSent((current) => ({ ...current, sending: true }));
    const latestRunId = organizer.latestRun?.runId ?? null;
    const ok = await send(organizer, designSpreadMessage(board));
    setSent((current) => ({
      ...current,
      sending: false,
      sentAfterRun: ok ? latestRunId : current.sentAfterRun,
    }));
  };
  return (
    <>
      <DesignWorkspace
        threadRef={threadRef}
        title={board.title}
        composer={selection.composer}
        actions={
          <>
            {thread !== null && selection.pageSelected ? (
              <DesignPageVersions thread={thread} />
            ) : null}
            {started && looksChosen ? (
              <Button
                size="xs"
                disabled={working || organizerState.type === "working"}
                onClick={() => setHandingOff(true)}
              >
                <T context="button: gives the finished design to an agent that builds it">
                  Have an agent build it
                </T>
              </Button>
            ) : null}
          </>
        }
        renderCanvas={(showConversation) => (
          <DesignBoardCanvas
            board={board}
            designs={designs}
            organizer={organizer}
            organizerState={organizerState}
            spreadAsked={sent.sending || sent.sentAfterRun !== null}
            cwd={cwd}
            thread={thread}
            selection={selection}
            onMoveTo={(design, ids) => {
              setCurrentId(design.threadId);
              selection.selectIn(design, ids);
            }}
            canOperate={canOperate}
            onSpread={() => void spread()}
            onShowConversation={showConversation}
          />
        )}
      />
      {handingOff ? (
        <Suspense>
          <DesignBoardHandoff
            board={board}
            designs={designs}
            organizer={organizer}
            cwd={cwd}
            canOperate={canOperate}
            onClose={() => setHandingOff(false)}
          />
        </Suspense>
      ) : null}
    </>
  );
}

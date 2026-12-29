import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesignBoard } from "@t3tools/contracts/designs";
import { designLead } from "@t3tools/shared/designStudio";
import { part, plural, T, useGT, Var } from "gt-react";

import { useQuietThreadShell } from "~/state/entities";

import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import type { ScreenPlace } from "./designBoardLayout";
import { CanvasNotice, ShowConversationButton } from "./DesignStatus";
import type { DesignAgentState } from "./useDesignThread";

/** What comes next for the set as a whole; each screen says what its own agent does. */
export function DesignBoardStatus(props: {
  readonly environmentId: EnvironmentId;
  readonly board: DesignBoard;
  readonly places: ReadonlyArray<ScreenPlace>;
  readonly organizer: DesignAgentState;
  /** The organizer was asked to start the other screens. */
  readonly spreadAsked: boolean;
  readonly canOperate: boolean;
  readonly onSpread: () => void;
  readonly onShowConversation: () => void;
}) {
  const { board, places, organizer } = props;
  const gt = useGT();
  const lead = places.find(({ screen }) => screen.name === board.lead);
  const awaited = designLead(board, lead?.design ?? null);
  const leadShell = useQuietThreadShell(
    lead === undefined || lead.screen.threadId === null
      ? null
      : scopeThreadRef(props.environmentId, lead.screen.threadId),
  );
  const leadWorking = threadRuntimeIsActive(leadShell?.runtime);
  const waiting = board.screens.filter(({ threadId }) => threadId === null).length;
  if (organizer.type === "asking") {
    return (
      <CanvasNotice>
        <span className="text-foreground">
          <T>The agent needs an answer from you before it can go on.</T>
        </span>
        <ShowConversationButton onClick={props.onShowConversation} />
      </CanvasNotice>
    );
  }
  if (awaited !== null) {
    const { name } = awaited;
    return (
      <CanvasNotice>
        {awaited.threadId === null || leadWorking ? (
          <>
            {leadWorking || organizer.type === "working" ? <Spinner size="sm" /> : null}
            <span>
              <T>
                “<Var name="screen">{name}</Var>” comes first. The other screens follow its look.
              </T>
            </span>
          </>
        ) : (
          <span>
            <T>
              Choose a look for “<Var name="screen">{name}</Var>”. The other screens follow it.
            </T>
          </span>
        )}
      </CanvasNotice>
    );
  }
  if (waiting === 0) return null;
  const organizing = organizer.type === "working";
  if (organizing && (props.spreadAsked || board.lead === null)) {
    return (
      <CanvasNotice>
        <Spinner size="sm" />
        <T>Starting the other screens</T>
      </CanvasNotice>
    );
  }
  return (
    <CanvasNotice>
      {lead === undefined ? null : (
        <span>
          <T>
            “<Var name="screen">{lead.screen.name}</Var>” has its look. Change it until you like it.
          </T>
        </span>
      )}
      <Button
        size="xs"
        disabled={!props.canOperate || leadWorking || organizing}
        onClick={props.onSpread}
      >
        {gt`${plural(
          { count: waiting },
          {
            one: "Start the other screen",
            other: part`Start the other ${{ count: waiting }} screens`,
          },
        )}`}
      </Button>
    </CanvasNotice>
  );
}

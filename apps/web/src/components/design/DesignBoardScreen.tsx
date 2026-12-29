import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { designProgress } from "@t3tools/shared/designStudio";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { use } from "react";

import { textDirection } from "~/textDirection";
import { buildThreadRouteParams } from "~/threadRoutes";

import { type HtmlPicker, HtmlPickContext } from "../files/htmlPickContext";
import { HtmlTweakValuesContext } from "../files/htmlTweakValuesContext";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import type { ScreenPlace } from "./designBoardLayout";
import { type CanvasFrame, PAGE_ID } from "./designCanvasLayout";
import { CanvasLabel, DesignFrame, FrameMessage } from "./DesignFrame";
import { DesignRounds, useMissingVariants, usePageNote } from "./DesignRounds";
import { DesignWork } from "./DesignStatus";
import { useDesignFile, useDesignThread, type DesignThread } from "./useDesignThread";

const NOT_PICKING: HtmlPicker = { picking: false, picked: [], onPick: () => {} };
const NOTHING: ReadonlyArray<string> = [];

/** What the user selected on this screen; null while they work on another one. */
export interface ScreenSelection {
  readonly selected: ReadonlyArray<string>;
  readonly pageSelected: boolean;
  readonly picker: HtmlPicker;
}

interface ScreenProps {
  readonly organizer: EnvironmentThreadShell;
  readonly place: ScreenPlace;
  readonly oldShown: boolean;
  readonly selection: ScreenSelection | null;
  /** The page of this screen that the pointer goes into. */
  readonly entered: string | null;
  readonly onSelect: (id: string) => void;
  readonly onSelectRound: (ids: ReadonlyArray<string>) => void;
  readonly onEnter: (id: string) => void;
}

/** One screen of a board: its page, or the place kept for it, and its rounds. */
export function DesignBoardScreen(props: ScreenProps) {
  const { organizer, place } = props;
  const thread = useDesignThread(organizer.environmentId, place.design, {
    screen: place.screen,
    organizer,
  });
  return thread === null ? <EmptyScreen {...props} /> : <MadeScreen {...props} thread={thread} />;
}

/** The place kept for a screen, with what it is for. */
function EmptyScreen({ place }: ScreenProps) {
  const { page, screen } = place;
  const { name, purpose } = screen;
  return (
    <section
      aria-label={name}
      className="absolute"
      style={{ left: page.x, top: page.y, width: page.width, height: page.height }}
    >
      <CanvasLabel name={name} text="" />
      <div className="absolute inset-0 overflow-hidden rounded-xl border-(length:--canvas-line) border-dashed bg-card/60">
        <FrameMessage>
          {place.design === null ? (
            <p className="line-clamp-4" dir={textDirection(purpose)}>
              {purpose}
            </p>
          ) : (
            <Spinner size="md" />
          )}
        </FrameMessage>
      </div>
    </section>
  );
}

function MadeScreen(props: ScreenProps & { readonly thread: DesignThread }) {
  const { thread, place, selection, entered, onSelect, onEnter } = props;
  const { page, phone, rounds, old, screen } = place;
  const gt = useGT();
  const { picked, rounds: asked } = designProgress(thread.design.steps);
  const file = useDesignFile(thread, page.path);
  const note = usePageNote(thread.design.steps);
  const missingVariants = useMissingVariants(thread);
  const missing = [
    ...missingVariants,
    // Without a round it was asked for the page itself.
    ...(asked === 0 && file.contents === null && !file.loading ? [page.path] : []),
  ];
  const values = use(HtmlTweakValuesContext);
  const frame = (shown: CanvasFrame) => (
    <DesignFrame
      key={shown.id}
      frame={shown}
      name={shown.kind === "page" ? screen.name : gt`Phone`}
      note={shown.kind === "page" ? (note ?? screen.purpose) : null}
      status={
        shown.kind === "page" && (thread.agent.type !== "idle" || missing.length > 0) ? (
          <ScreenStatus thread={thread} missing={missing} rounds={rounds} />
        ) : undefined
      }
      empty={
        asked > 0 && picked === null ? <T>It comes from the page you choose below</T> : undefined
      }
      thread={thread}
      selected={selection?.pageSelected ?? false}
      entered={entered === shown.id}
      loads
      followed
      onSelect={() => onSelect(PAGE_ID)}
      onEnter={() => onEnter(shown.id)}
    />
  );
  return (
    <>
      {/* Both are always there: another shape of the tree would load the page again. */}
      <HtmlPickContext value={selection?.picker ?? NOT_PICKING}>
        <HtmlTweakValuesContext value={selection === null ? null : values}>
          {frame(page)}
          {phone === null ? null : frame(phone)}
        </HtmlTweakValuesContext>
      </HtmlPickContext>
      {[rounds, ...(props.oldShown ? [old] : [])].map((rows) => (
        <DesignRounds
          key={rows === old ? "old" : "rounds"}
          thread={thread}
          rows={rows}
          selected={selection?.selected ?? NOTHING}
          entered={entered}
          onSelect={onSelect}
          onSelectRound={props.onSelectRound}
          onEnter={onEnter}
        />
      ))}
    </>
  );
}

/** What the screen's sub does or needs, beside the screen's name. */
function ScreenStatus(props: {
  readonly thread: DesignThread;
  readonly missing: ReadonlyArray<string>;
  readonly rounds: ScreenPlace["rounds"];
}) {
  const { thread, missing, rounds } = props;
  const { agent, canOperate, retry, threadRef } = thread;
  if (agent.type === "working") {
    return (
      <span role="status" className="flex min-w-0 items-center gap-1 text-muted-foreground">
        <Spinner size="xs" />
        <span className="min-w-0 truncate">
          <DesignWork
            thread={thread}
            variantIn={(path) =>
              rounds.flatMap(({ frames }) => frames).find((frame) => frame.path === path)?.id
            }
          />
        </span>
      </span>
    );
  }
  return (
    <span role="status" className="flex min-w-0 items-center gap-1.5">
      <span className="min-w-0 truncate text-warning-foreground">
        {agent.type === "asking" ? (
          <T>Needs an answer from you</T>
        ) : agent.type === "failed" ? (
          agent.error
        ) : (
          <T>Stopped before it was done</T>
        )}
      </span>
      {agent.type === "asking" || missing.length === 0 ? null : (
        <Button
          size="xs"
          variant="outline"
          disabled={!canOperate}
          onClick={() => void retry(missing)}
        >
          <T>Try again</T>
        </Button>
      )}
      <OpenThreadButton threadRef={threadRef} />
    </span>
  );
}

function OpenThreadButton({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const navigate = useNavigate();
  return (
    <Button
      size="xs"
      variant="outline"
      onClick={() =>
        void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(threadRef),
        })
      }
    >
      <T context="button: opens the thread of the agent that makes a screen">Open its thread</T>
    </Button>
  );
}

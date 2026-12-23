import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { Design, DesignBoard } from "@t3tools/contracts";
import { designLead, designPagePath } from "@t3tools/shared/designStudio";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { HtmlTweaks } from "../files/HtmlTweaks";
import { useProjectFileQuery } from "../files/projectFilesQueryState";
import { Button } from "../ui/button";
import {
  CanvasBarDivider,
  type CanvasScreen,
  CanvasStage,
  type CanvasView,
  SMALLEST_OVERVIEW,
} from "./CanvasStage";
import {
  type BoardLayout,
  designBoardLayout,
  newestOf,
  screenArrivals,
  type ScreenPlace,
} from "./designBoardLayout";
import { DesignBoardScreen } from "./DesignBoardScreen";
import { DesignBoardStatus } from "./DesignBoardStatus";
import { boundsOf, PAGE_ID, readVariantName, viewOf } from "./designCanvasLayout";
import { DesignToolbar } from "./DesignToolbar";
import type { DesignSelection } from "./useDesignSelection";
import type { DesignAgentState, DesignThread } from "./useDesignThread";

/** A page on the board: which screen's, and its id there. */
interface Spot {
  readonly folder: string;
  readonly id: string;
}

/** What the camera keeps in view: null once the user moved it themselves. */
type Shot =
  | { readonly on: "opening" | "all" | "pages" | "newest" }
  | ({ readonly on: "row" | "frame" } & Spot)
  | null;

type Arrivals = Readonly<Record<string, number>>;

/**
 * Screens that are designed together, each made by its own agent. A selected page is what the
 * conversation's words are about, and they go to the agent that makes that screen.
 */
export default function DesignBoardCanvas(props: {
  readonly board: DesignBoard;
  readonly designs: ReadonlyArray<Design | null>;
  readonly organizer: EnvironmentThreadShell;
  readonly organizerState: DesignAgentState;
  readonly spreadAsked: boolean;
  readonly cwd: string;
  /** The screen the user works on; null before they selected one. */
  readonly thread: DesignThread | null;
  readonly selection: DesignSelection;
  /** Selects a page of a screen the user did not work on yet. */
  readonly onMoveTo: (design: Design, id: string) => void;
  readonly canOperate: boolean;
  readonly onSpread: () => void;
  readonly onShowConversation: () => void;
}) {
  const { board, organizer, thread, selection } = props;
  const { environmentId } = organizer;
  const gt = useGT();
  const layout = designBoardLayout(board.screens, props.designs);
  const { places } = layout;
  const [screen, setScreen] = useState<CanvasScreen | null>(null);

  // What puts something new on the canvas also takes the camera there; other changes leave it.
  const arrivals: Arrivals = Object.fromEntries(
    places.map((place) => [place.screen.folder, screenArrivals(place)]),
  );
  const [place, setPlace] = useState<{
    readonly arrivals: Arrivals;
    readonly shot: Shot;
    /** The page the pointer goes into. */
    readonly entered: Spot | null;
  }>({ arrivals, shot: { on: "opening" }, entered: null });
  const arrived = places.filter(
    ({ screen: { folder } }) => arrivals[folder] !== (place.arrivals[folder] ?? 0),
  );
  const { shot, entered } =
    arrived.length === 0 ? place : { shot: { on: "newest" } as const, entered: null };
  const go = (next: { readonly shot?: Shot; readonly entered?: Spot | null }) =>
    setPlace({ arrivals, shot, entered, ...next });
  const lead = places.find((one) => one.screen.name === board.lead);
  const choosing = designLead(board, lead?.design ?? null) !== null;
  const view = screen === null ? null : viewFor({ shot, screen, layout, arrived, choosing });

  const current =
    thread === null
      ? undefined
      : places.find(({ design }) => design?.threadId === thread.design.threadId);
  const pagePath = current === undefined ? null : designPagePath(current.screen);
  // The screen itself keeps this up to date.
  const page = useProjectFileQuery(environmentId, props.cwd, pagePath, pagePath !== null);
  const contents = page.data !== null && !page.data.truncated ? page.data.contents : null;
  const { parts, picking } = selection;
  const picker = {
    picking,
    picked: parts.map(({ selector }) => selector),
    onPick: selection.pickPart,
  };

  const leave = (next: Shot) => {
    selection.setPicking(false);
    go({ shot: next, entered: null });
  };
  const select = ({ design }: ScreenPlace, id: string) => {
    if (design === null) return;
    if (design.threadId === thread?.design.threadId) selection.toggle(id);
    else {
      props.onMoveTo(design, id);
      if (entered !== null) leave(shot);
    }
  };
  const enter = ({ design, screen: { folder } }: ScreenPlace, id: string) => {
    if (design === null) return;
    props.onMoveTo(design, readVariantName(id) === null ? PAGE_ID : id);
    go({ shot: { on: "frame", folder, id }, entered: { folder, id } });
  };
  const enteredId =
    current !== undefined && entered?.folder === current.screen.folder ? entered.id : null;
  const toolbarId = enteredId ?? selection.selected.at(-1);
  const toolbarFrame =
    current === undefined ? undefined : framesOf(current).find(({ id }) => id === toolbarId);
  return (
    <div className="@container flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col @3xl:flex-row">
        <HtmlTweaks
          target={{ environmentId, cwd: props.cwd, relativePath: pagePath ?? "" }}
          contents={thread?.canWrite ? contents : null}
          side={{
            open: selection.controlsOpen,
            disabled: thread?.agent.type === "working",
            onClose: selection.closeControls,
          }}
        >
          <CanvasStage
            label={gt`Design canvas`}
            onScreen={setScreen}
            view={view}
            onMoved={() => go({ shot: null })}
            onBackground={() => (entered === null ? selection.clear() : leave(null))}
            onEscape={entered === null ? null : () => leave({ on: "row", ...entered })}
            percent
            bar={
              <>
                <CanvasBarDivider />
                <Button size="xs" variant="ghost" onClick={() => leave({ on: "pages" })}>
                  <T context="button: brings every screen of the set into view">All screens</T>
                </Button>
                {places.every(({ rounds }) => rounds.length === 0) ? null : (
                  <Button size="xs" variant="ghost" onClick={() => leave({ on: "all" })}>
                    <T context="button: fits every page of the design on the canvas">See all</T>
                  </Button>
                )}
              </>
            }
            overlay={
              <>
                <DesignBoardStatus
                  environmentId={environmentId}
                  board={board}
                  places={places}
                  organizer={props.organizerState}
                  spreadAsked={props.spreadAsked}
                  canOperate={props.canOperate}
                  onSpread={props.onSpread}
                  onShowConversation={props.onShowConversation}
                />
                {thread === null ||
                current === undefined ||
                toolbarFrame === undefined ||
                screen === null ? null : (
                  <DesignToolbar
                    thread={thread}
                    selection={selection}
                    frame={toolbarFrame}
                    screen={screen}
                    entered={enteredId !== null}
                    onEnter={() => enter(current, toolbarFrame.id)}
                    onLeave={() =>
                      leave({ on: "row", folder: current.screen.folder, id: toolbarFrame.id })
                    }
                    onShowPage={() => {
                      selection.selectPage();
                      go({
                        shot: { on: "frame", folder: current.screen.folder, id: PAGE_ID },
                        entered: null,
                      });
                    }}
                  />
                )}
              </>
            }
          >
            {places.map((one) => (
              <DesignBoardScreen
                key={one.screen.folder}
                organizer={organizer}
                place={one}
                selection={
                  one === current
                    ? { selected: selection.selected, pageSelected: selection.pageSelected, picker }
                    : null
                }
                entered={entered?.folder === one.screen.folder ? entered.id : null}
                onSelect={(id) => select(one, id)}
                onEnter={(id) => enter(one, id)}
              />
            ))}
          </CanvasStage>
        </HtmlTweaks>
      </div>
    </div>
  );
}

const framesOf = ({ page, phone, rounds }: ScreenPlace) => [
  page,
  ...(phone === null ? [] : [phone]),
  ...rounds.flatMap(({ frames }) => frames),
];

function viewFor(input: {
  readonly shot: Shot;
  readonly screen: CanvasScreen;
  readonly layout: BoardLayout;
  /** Screens with something new since the user last moved the camera. */
  readonly arrived: ReadonlyArray<ScreenPlace>;
  /** The look of the set is still being chosen, from a round below the screens. */
  readonly choosing: boolean;
}): CanvasView {
  const { shot, screen, layout, arrived, choosing } = input;
  if (shot === null) return null;
  const pages = viewOf(layout.pages, screen);
  switch (shot.on) {
    case "pages":
      return pages;
    case "all":
    case "opening": {
      const all = viewOf(
        boundsOf([layout.pages, ...layout.places.flatMap(({ rounds }) => rounds)]),
        screen,
      );
      // Once the look is chosen, the rounds it came from are history.
      const onPages = !choosing || all.zoom < SMALLEST_OVERVIEW;
      return shot.on === "opening" && onPages ? pages : all;
    }
    case "newest": {
      const [only, another] = arrived;
      // Several at once are the screens starting together.
      return only === undefined || another !== undefined ? pages : viewOf(newestOf(only), screen);
    }
    case "row":
    case "frame": {
      const place = layout.places.find((one) => one.screen.folder === shot.folder);
      if (place === undefined) return pages;
      const row = place.rounds.find(({ frames }) => frames.some(({ id }) => id === shot.id));
      if (shot.on === "row") return row === undefined ? pages : viewOf(row, screen);
      const frame = framesOf(place).find(({ id }) => id === shot.id);
      return viewOf(frame ?? place.page, screen);
    }
  }
}

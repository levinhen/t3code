import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { nextNeedsYou, startNeedsYouRound } from "@t3tools/client-runtime/state/status-board";
import type { AnyRouter } from "@tanstack/react-router";
import { msg, mSource, type M } from "gt-react";

import { isCommandPaletteOpen } from "../commandPaletteBus";
import { toastManager } from "../components/ui/toast";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { recordBehavior } from "../state/behaviorLog";
import { statusBoardAtom } from "../state/statusBoard";
import { buildThreadRouteParams, resolveThreadRouteTarget } from "../threadRoutes";
import { registerCommands } from "./dispatcher";
import { startNextNeedsYouTap } from "./nextNeedsYouTap";

// Outlives each jump, so the walk doesn't return to a thread it opened that still waits.
let round = startNeedsYouRound();

/** Starts over from the top of the Status page, going through the project it shows first. */
export function goToFirstNeedsYou(router: AnyRouter, m: M, projectKey: string | null): void {
  round = startNeedsYouRound(projectKey);
  goToNextNeedsYou(router, m);
}

/** Opens the next thread that needs the user (see `nextNeedsYou`), or says that none does. */
export function goToNextNeedsYou(router: AnyRouter, m: M = mSource): void {
  const target = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
  const currentKey = target?.kind === "server" ? scopedThreadKey(target.threadRef) : null;
  const { key: next, round: nextRound } = nextNeedsYou(
    appAtomRegistry.get(statusBoardAtom),
    currentKey,
    round,
  );
  round = nextRound;
  const threadRef = next === null ? null : parseScopedThreadKey(next);
  recordBehavior("next_needs_you.jumped", { data: { found: threadRef !== null } });
  if (threadRef === null) {
    toastManager.add({
      id: "next-needs-you",
      type: "info",
      title: m(msg("Nothing else needs you right now")),
      timeout: 2000,
    });
    return;
  }
  void router.navigate({
    to: "/$environmentId/$threadId",
    params: buildThreadRouteParams(threadRef),
  });
}

export function installNextNeedsYouCommand(router: AnyRouter, m: M = mSource): () => void {
  const stopCommand = registerCommands(
    {
      "thread.nextNeedsYou": (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) goToNextNeedsYou(router, m);
      },
    },
    { when: () => !isCommandPaletteOpen() },
  );
  const stopTap = startNextNeedsYouTap();
  return () => {
    stopTap();
    stopCommand();
  };
}

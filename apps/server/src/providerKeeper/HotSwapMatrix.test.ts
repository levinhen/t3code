import { describe, it } from "@effect/vitest";

import {
  type AcpHotSwapState,
  acpRegistryHotSwapDriver,
  antigravityHotSwapDriver,
} from "../../testkit/hotSwap/AcpHotSwapDrivers.ts";
import {
  type ClaudeHotSwapState,
  claudeHotSwapDriver,
} from "../../testkit/hotSwap/ClaudeHotSwapDriver.ts";
import {
  type CodexHotSwapState,
  codexHotSwapDriver,
} from "../../testkit/hotSwap/CodexHotSwapDriver.ts";
import {
  type HotSwapDriver,
  type HotSwapOutcome,
  runHotSwap,
} from "../../testkit/hotSwap/HotSwapHarness.ts";

/**
 * What a hot swap does with each provider's agent in each state an install can catch it in. Each
 * row runs the provider's real adapter on its mock agent through a real keeper. A keeper protocol
 * or state without a row here is a decision nobody made. Cursor, Grok, Muse Code, OpenCode and Pi
 * never spawn through the keeper, so they always restart cold.
 */
const matrix = <State extends string>(
  provider: string,
  driver: HotSwapDriver<State>,
  rows: Record<State, HotSwapOutcome>,
) =>
  describe(provider, () => {
    const cases = (Object.entries(rows) as Array<[State, HotSwapOutcome]>).map(
      ([state, outcome]) => ({ state, outcome }),
    );
    it.live.each(cases)("$state → $outcome", ({ state, outcome }) =>
      runHotSwap({ driver, state, expect: outcome }),
    );
    // An agent whose thread the next server does not continue would run unwatched.
    it.live("thread not continued → cold", () =>
      runHotSwap({ driver, state: cases[0]!.state, expect: "cold", continued: false }),
    );
  });

describe("hot swap matrix", () => {
  matrix<ClaudeHotSwapState>("Claude", claudeHotSwapDriver, {
    "turn running": "joins",
    "idle, background shell": "joins",
    "idle, background subagent": "joins",
  });
  matrix<CodexHotSwapState>("Codex", codexHotSwapDriver, {
    "turn running": "joins",
    "turn running, earlier command": "joins",
    "idle, background command": "joins",
  });
  matrix<AcpHotSwapState>("Antigravity", antigravityHotSwapDriver, {
    "turn running": "joins",
    "idle, command running": "joins",
  });
  matrix<AcpHotSwapState>("ACP (Registry, Kiro, fx)", acpRegistryHotSwapDriver, {
    "turn running": "joins",
    // Only agy is held with no prompt open; other agents' commands restart cold.
    "idle, command running": "cold",
  });
});

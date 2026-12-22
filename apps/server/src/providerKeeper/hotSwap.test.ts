import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { makeRestartLogRecorder } from "../observability/RestartLog.testkit.ts";
import { handOffRunningAgents } from "./hotSwap.ts";
import * as ProviderKeeper from "./ProviderKeeper.ts";

it.effect.each([{ requested: true }, { requested: false }])(
  "records a shutdown with its continued threads, hot swap requested: $requested",
  ({ requested }) => {
    const log = makeRestartLogRecorder();
    return Effect.gen(function* () {
      yield* handOffRunningAgents(new Set(["thread:a", "thread:b"]));
      expect(log.entries).toEqual([{ event: "shutdown", hotSwap: requested, continuedThreads: 2 }]);
    }).pipe(
      log.provide,
      Effect.provideService(ProviderKeeper.ProviderKeeper, {
        processKeeper: {
          spawner: ({ fallback }) => fallback,
          continueInFlightPrompt: () => Effect.succeed(false),
        },
        takeHotSwapRequest: Effect.succeed(requested),
        holdRunningAgents: () => Effect.succeed(0),
      }),
    );
  },
);

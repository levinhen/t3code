// Tells CheckoutEdits which files each finished tool call wrote, whatever the provider.
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as CheckoutEdits from "../git/CheckoutEdits.ts";
import { forkParked } from "../serverActivation.ts";
import * as Orchestrator from "./Orchestrator.ts";

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const checkoutEdits = yield* CheckoutEdits.CheckoutEdits;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* forkParked(
      Stream.runForEach(orchestrator.streamReactorEvents("withTurnItems"), (event) =>
        event.type === "turn-item.updated" &&
        (event.payload.type === "file_change" || event.payload.type === "command_execution") &&
        (event.payload.status === "completed" || event.payload.status === "failed")
          ? checkoutEdits.recordTurnItem(event.payload)
          : Effect.void,
      ),
    );
  }),
);

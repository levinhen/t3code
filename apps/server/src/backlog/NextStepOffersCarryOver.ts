// Keeps the next steps an agent offered in a turn that a restart cut short: the run that continues
// the turn takes the offer over.
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { forkParked } from "../serverActivation.ts";
import * as NextStepOffers from "./NextStepOffers.ts";

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const offers = yield* NextStepOffers.NextStepOffers;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    // Updates count too: right after a start the run can be created before this follows along.
    yield* forkParked(
      Stream.runForEach(orchestrator.streamReactorEvents("lifecycle"), (event) =>
        (event.type === "run.created" || event.type === "run.updated") &&
        event.payload.restartContinuationOfRunId !== undefined
          ? offers.carryOver(event.payload)
          : Effect.void,
      ),
    );
  }),
);

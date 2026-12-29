// Puts rounds on the design page that an agent made after words in its conversation. Only requests
// from the canvas come with a step of their own.
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { isOrchestrationV2WorkActive } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { isActiveRun } from "../orchestration-v2/CommandPolicy.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { forkParked } from "../serverActivation.ts";
import * as Designs from "./Designs.ts";

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const designs = yield* Designs.Designs;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const record = (threadId: ThreadId) =>
      designs.recordUnaskedRounds(threadId).pipe(
        Effect.timeout("20 seconds"),
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not record the rounds of a design.", { threadId, cause }),
        ),
      );
    const follow = Stream.runForEach(orchestrator.streamReactorEvents("withTurnItems"), (event) => {
      switch (event.type) {
        case "turn-item.updated":
          return (event.payload.type === "file_change" ||
            event.payload.type === "command_execution") &&
            !isOrchestrationV2WorkActive(event.payload.status)
            ? record(event.payload.threadId)
            : Effect.void;
        // Pages can also come from the thread's own subagents.
        case "run.updated":
          return isActiveRun(event.payload) ? Effect.void : record(event.payload.threadId);
        default:
          return Effect.void;
      }
    });
    // What was written while no server followed along.
    const catchUp = designs.subscribe().pipe(
      Stream.take(1),
      Stream.runForEach((snapshot) =>
        Effect.forEach(new Set(snapshot.designs.map(({ threadId }) => threadId)), record, {
          discard: true,
        }),
      ),
      Effect.ignoreCause({ log: true }),
    );
    yield* forkParked(Effect.all([follow, catchUp], { concurrency: 2, discard: true }));
  }),
);

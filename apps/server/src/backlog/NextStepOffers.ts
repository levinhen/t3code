// The latest suggest_next_steps offer of each thread, kept so its card and its place on the status
// board survive restarts and show on every device.
import type { NextStepOffer, NextStepOffersSnapshot } from "@t3tools/contracts/backlog";
import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { NextStepActivity, NextStepActivityInput, OrchestrationV2NextStep, OrchestrationV2PromptSuggestion, OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

/** What the user did that answers an offer, so its thread no longer waits on it. */
const CLOSING_ACTIVITIES: ReadonlySet<NextStepActivity> = new Set([
  "dismissed",
  "new_thread",
  "later",
]);

const StoredSteps = Schema.fromJsonString(
  Schema.Array(Schema.Struct({ prompt: Schema.String, newThread: Schema.Boolean })),
);
const encodeSteps = Schema.encodeEffect(StoredSteps);
const decodeSteps = Schema.decodeUnknownOption(StoredSteps);

interface OfferRow {
  readonly thread_id: string;
  readonly run_id: string;
  readonly steps: string;
}

const offerOf = (row: OfferRow): ReadonlyArray<NextStepOffer> => {
  const steps = Option.getOrElse(decodeSteps(row.steps), () => []);
  const [first] = steps;
  return first === undefined
    ? []
    : [
        {
          threadId: ThreadId.make(row.thread_id),
          runId: RunId.make(row.run_id),
          prompt: first.prompt,
          stepCount: steps.length,
        },
      ];
};

const suggestionOf = (row: Pick<OfferRow, "run_id" | "steps"> | undefined) => {
  const steps = row === undefined ? [] : Option.getOrElse(decodeSteps(row.steps), () => []);
  const [first] = steps;
  return row === undefined || first === undefined
    ? null
    : { runId: RunId.make(row.run_id), text: first.prompt, nextSteps: steps };
};

export class NextStepOffers extends Context.Service<
  NextStepOffers,
  {
    /** Never fails: losing the record must not fail the tool call that offered the steps. */
    readonly record: (input: {
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly steps: ReadonlyArray<OrchestrationV2NextStep>;
    }) => Effect.Effect<void>;
    readonly recordActivity: (input: NextStepActivityInput) => Effect.Effect<void>;
    /**
     * Moves the offer of a turn a restart cut short to the run that continues it. A turn that had
     * ended keeps its offer, which the continuation then replaces like any later turn.
     */
    readonly carryOver: (
      continuation: Pick<OrchestrationV2Run, "id" | "threadId" | "restartContinuationOfRunId">,
    ) => Effect.Effect<void>;
    /** The thread's open offer, or the provider's prediction for any other run. */
    readonly suggestions: (
      threadId: ThreadId,
      predictions: Stream.Stream<OrchestrationV2PromptSuggestion>,
    ) => Stream.Stream<OrchestrationV2PromptSuggestion>;
    /** Open offers whose run is still the thread's latest, then again after every change. */
    readonly subscribe: () => Stream.Stream<NextStepOffersSnapshot>;
  }
>()("t3/backlog/NextStepOffers") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const changes = yield* PubSub.sliding<void>(1);

  // Runs after the offered one take it over, except a steer that was cancelled before it started.
  // Settled, archived and deleted threads drop out, which keeps the list to threads still open.
  const list = Effect.fn("NextStepOffers.list")(function* () {
    const rows = yield* sql<OfferRow>`
      SELECT offer.thread_id, offer.run_id, offer.steps
      FROM fork_next_step_offers offer
      JOIN orchestration_v2_projection_threads thread ON thread.thread_id = offer.thread_id
      JOIN orchestration_v2_projection_runs offered ON offered.run_id = offer.run_id
      WHERE offer.closed_at IS NULL
        AND thread.deleted_at IS NULL
        AND thread.archived_at IS NULL
        AND (
          json_valid(thread.payload_json) = 0
          OR json_extract(thread.payload_json, '$.settledOverride') IS NOT 'settled'
        )
        AND NOT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_runs later
          WHERE later.thread_id = offer.thread_id
            AND later.ordinal > offered.ordinal
            AND NOT (
              later.status = 'cancelled'
              AND json_valid(later.payload_json) = 1
              AND json_extract(later.payload_json, '$.startedAt') IS NULL
            )
        )
      ORDER BY offer.offered_at DESC
    `.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not read next-step offers.", cause).pipe(Effect.as([])),
      ),
    );
    return { offers: rows.flatMap(offerOf) };
  });

  const subscribe = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(changes);
        return Stream.concat(
          Stream.fromEffect(list()),
          Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => list())),
        );
      }),
    );

  const record = Effect.fn("NextStepOffers.record")(function* (input: {
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly steps: ReadonlyArray<OrchestrationV2NextStep>;
  }) {
    const offeredAt = DateTime.formatIso(yield* DateTime.now);
    yield* encodeSteps(input.steps).pipe(
      Effect.flatMap(
        (steps) => sql`
          INSERT INTO fork_next_step_offers (thread_id, run_id, steps, offered_at, closed_at)
          VALUES (${input.threadId}, ${input.runId}, ${steps}, ${offeredAt}, NULL)
          ON CONFLICT (thread_id) DO UPDATE SET
            run_id = excluded.run_id,
            steps = excluded.steps,
            offered_at = excluded.offered_at,
            closed_at = NULL
        `,
      ),
      Effect.andThen(PubSub.publish(changes, undefined)),
      Effect.ignoreCause({ log: true }),
    );
  });

  const recordActivity = Effect.fn("NextStepOffers.recordActivity")(function* (
    input: NextStepActivityInput,
  ) {
    if (!CLOSING_ACTIVITIES.has(input.activity)) return;
    const closedAt = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      UPDATE fork_next_step_offers SET closed_at = ${closedAt}
      WHERE thread_id = ${input.threadId} AND run_id = ${input.runId} AND closed_at IS NULL
      RETURNING thread_id
    `.pipe(
      Effect.flatMap((rows) =>
        rows.length === 0 ? Effect.void : PubSub.publish(changes, undefined),
      ),
      Effect.ignoreCause({ log: true }),
    );
  });

  const carryOver = Effect.fn("NextStepOffers.carryOver")(function* (
    continuation: Pick<OrchestrationV2Run, "id" | "threadId" | "restartContinuationOfRunId">,
  ) {
    const sourceRunId = continuation.restartContinuationOfRunId;
    if (sourceRunId === undefined) return;
    yield* sql`
      UPDATE fork_next_step_offers SET run_id = ${continuation.id}
      WHERE thread_id = ${continuation.threadId} AND run_id = ${sourceRunId}
        AND EXISTS (
          SELECT 1 FROM orchestration_v2_projection_runs source
          WHERE source.run_id = ${sourceRunId} AND source.status = 'cancelled'
        )
      RETURNING thread_id
    `.pipe(
      Effect.flatMap((rows) =>
        rows.length === 0 ? Effect.void : PubSub.publish(changes, undefined),
      ),
      Effect.ignoreCause({ log: true }),
    );
  });

  // Clients drop an offer once a later run takes over, so only closed ones and deleted threads
  // are left out here.
  const openOffer = Effect.fn("NextStepOffers.openOffer")(function* (threadId: ThreadId) {
    const rows = yield* sql<Pick<OfferRow, "run_id" | "steps">>`
      SELECT offer.run_id, offer.steps
      FROM fork_next_step_offers offer
      JOIN orchestration_v2_projection_threads thread ON thread.thread_id = offer.thread_id
      WHERE offer.thread_id = ${threadId}
        AND offer.closed_at IS NULL
        AND thread.deleted_at IS NULL
    `.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not read a thread's next-step offer.", { threadId, cause }).pipe(
          Effect.as([]),
        ),
      ),
    );
    return rows[0];
  });

  const suggestions = (
    threadId: ThreadId,
    predictions: Stream.Stream<OrchestrationV2PromptSuggestion>,
  ) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(changes);
        const offers = Stream.concat(
          Stream.fromEffect(openOffer(threadId)),
          Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => openOffer(threadId))),
        ).pipe(
          Stream.changesWith((a, b) => a?.run_id === b?.run_id && a?.steps === b?.steps),
          Stream.map(suggestionOf),
        );
        return Stream.zipLatestWith(predictions, offers, (prediction, offer) =>
          prediction === null || prediction.runId === offer?.runId ? offer : prediction,
        ).pipe(Stream.changes);
      }),
    );

  return NextStepOffers.of({ record, recordActivity, carryOver, suggestions, subscribe });
});

export const layer = Layer.effect(NextStepOffers, make);

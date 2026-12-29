import { assert, it } from "@effect/vitest";
import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2PromptSuggestion } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as NextStepOffers from "./NextStepOffers.ts";

const layer = NextStepOffers.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory));

const at = "2026-12-17T00:00:00.000Z";

const insertThread = (threadId: string, payload: Record<string, unknown> = {}) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) =>
      sql`INSERT INTO orchestration_v2_projection_threads ${sql.insert({
        thread_id: threadId,
        project_id: "project-1",
        title: threadId,
        default_provider: "codex",
        runtime_mode: "full-access",
        interaction_mode: "default",
        created_at: at,
        updated_at: at,
        payload_json: JSON.stringify(payload),
      })}`,
  );

const insertRun = (
  threadId: string,
  runId: string,
  ordinal: number,
  status = "completed",
  payload: Record<string, unknown> = { startedAt: at },
) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) =>
      sql`INSERT INTO orchestration_v2_projection_runs ${sql.insert({
        run_id: runId,
        thread_id: threadId,
        ordinal,
        provider: "codex",
        status,
        requested_at: at,
        payload_json: JSON.stringify(payload),
      })}`,
  );

const openOffers = Effect.flatMap(NextStepOffers.NextStepOffers, (offers) =>
  offers.subscribe().pipe(Stream.take(1), Stream.runHead),
).pipe(
  Effect.map((snapshot) =>
    snapshot._tag === "Some"
      ? snapshot.value.offers.map((offer) => `${offer.threadId}:${offer.prompt}:${offer.stepCount}`)
      : [],
  ),
);

const steps = (...prompts: ReadonlyArray<string>) =>
  prompts.map((prompt) => ({ prompt, newThread: false }));

/** What the thread's composer is served, over a provider that predicted `predicted`. */
const servedTo = Effect.fnUntraced(function* (
  threadId: string,
  predicted: OrchestrationV2PromptSuggestion = null,
) {
  const offers = yield* NextStepOffers.NextStepOffers;
  const served = yield* Queue.unbounded<OrchestrationV2PromptSuggestion>();
  yield* offers
    .suggestions(ThreadId.make(threadId), Stream.concat(Stream.succeed(predicted), Stream.never))
    .pipe(
      Stream.runForEach((suggestion) => Queue.offer(served, suggestion)),
      Effect.forkScoped,
    );
  return served;
});

it.layer(layer)("NextStepOffers", (it) => {
  it.effect("keeps a thread's latest offer open until a later run, a dismissal or a settle", () =>
    Effect.gen(function* () {
      const offers = yield* NextStepOffers.NextStepOffers;
      const sql = yield* SqlClient.SqlClient;
      for (const thread of ["waiting", "continued", "steered", "dismissed", "settled"]) {
        yield* insertThread(thread, thread === "settled" ? { settledOverride: "settled" } : {});
        yield* insertRun(thread, `${thread}-run-1`, 1);
        yield* offers.record({
          threadId: ThreadId.make(thread),
          runId: RunId.make(`${thread}-run-1`),
          steps: steps(`Next for ${thread}`, "Another"),
        });
      }
      // The user sent something after the offer.
      yield* insertRun("continued", "continued-run-2", 2);
      // A message promoted to Steer leaves a queued run cancelled before it started.
      yield* insertRun("steered", "steered-run-2", 2, "cancelled", {});
      yield* offers.recordActivity({
        threadId: ThreadId.make("dismissed"),
        runId: RunId.make("dismissed-run-1"),
        activity: "dismissed",
      });
      // Activities that leave the card up keep the offer.
      yield* offers.recordActivity({
        threadId: ThreadId.make("waiting"),
        runId: RunId.make("waiting-run-1"),
        activity: "tab",
      });

      assert.deepStrictEqual([...(yield* openOffers)].toSorted(), [
        "steered:Next for steered:2",
        "waiting:Next for waiting:2",
      ]);

      // A new offer in the same thread replaces the old one and reopens it.
      yield* insertRun("dismissed", "dismissed-run-2", 2);
      yield* offers.record({
        threadId: ThreadId.make("dismissed"),
        runId: RunId.make("dismissed-run-2"),
        steps: steps("Fresh step"),
      });
      const rows = yield* sql<{
        readonly closed_at: string | null;
      }>`SELECT closed_at FROM fork_next_step_offers WHERE thread_id = 'dismissed'`;
      assert.deepStrictEqual(rows, [{ closed_at: null }]);
      assert.include(yield* openOffers, "dismissed:Fresh step:1");
    }),
  );

  it.effect("serves a thread's offer after a restart, unless the user closed it", () =>
    Effect.gen(function* () {
      const offers = yield* NextStepOffers.NextStepOffers;
      for (const thread of ["kept", "closed"]) {
        yield* insertThread(thread);
        yield* insertRun(thread, `${thread}-run-1`, 1);
        yield* offers.record({
          threadId: ThreadId.make(thread),
          runId: RunId.make(`${thread}-run-1`),
          steps: steps("Deploy it", "Run the tests"),
        });
      }
      const closed = yield* servedTo("closed");
      assert.equal((yield* Queue.take(closed))?.text, "Deploy it");
      yield* offers.recordActivity({
        threadId: ThreadId.make("closed"),
        runId: RunId.make("closed-run-1"),
        activity: "dismissed",
      });
      assert.isNull(yield* Queue.take(closed));

      yield* Effect.gen(function* () {
        assert.deepStrictEqual(yield* Queue.take(yield* servedTo("kept")), {
          runId: RunId.make("kept-run-1"),
          text: "Deploy it",
          nextSteps: steps("Deploy it", "Run the tests"),
        });
        assert.isNull(yield* Queue.take(yield* servedTo("closed")));
      }).pipe(Effect.provide(Layer.fresh(NextStepOffers.layer)));
    }).pipe(Effect.scoped),
  );

  it.effect("serves the provider's prediction only for a run the agent offered nothing for", () =>
    Effect.gen(function* () {
      const offers = yield* NextStepOffers.NextStepOffers;
      yield* insertThread("predicted");
      yield* insertRun("predicted", "predicted-run-1", 1);
      yield* offers.record({
        threadId: ThreadId.make("predicted"),
        runId: RunId.make("predicted-run-1"),
        steps: steps("Offered"),
      });
      const servedOver = (runId: string) =>
        servedTo("predicted", { runId: RunId.make(runId), text: "Predicted" }).pipe(
          Effect.flatMap(Queue.take),
          Effect.map((suggestion) => suggestion?.text),
        );
      assert.equal(yield* servedOver("predicted-run-1"), "Offered");
      assert.equal(yield* servedOver("predicted-run-2"), "Predicted");
    }).pipe(Effect.scoped),
  );

  it.effect("moves the offer of a turn a restart cut short to the run that continues it", () =>
    Effect.gen(function* () {
      const offers = yield* NextStepOffers.NextStepOffers;
      for (const [thread, status] of [
        ["ended", "completed"],
        ["cut", "cancelled"],
      ] as const) {
        yield* insertThread(thread);
        yield* insertRun(thread, `${thread}-run-1`, 1, status);
        yield* offers.record({
          threadId: ThreadId.make(thread),
          runId: RunId.make(`${thread}-run-1`),
          steps: steps(`Next for ${thread}`),
        });
        yield* insertRun(thread, `${thread}-run-2`, 2);
      }
      const ended = yield* servedTo("ended");
      const cut = yield* servedTo("cut");
      assert.equal((yield* Queue.take(ended))?.runId, "ended-run-1");
      assert.equal((yield* Queue.take(cut))?.runId, "cut-run-1");

      for (const thread of ["ended", "cut"]) {
        yield* offers.carryOver({
          id: RunId.make(`${thread}-run-2`),
          threadId: ThreadId.make(thread),
          restartContinuationOfRunId: RunId.make(`${thread}-run-1`),
        });
      }

      assert.deepStrictEqual(yield* Queue.take(cut), {
        runId: RunId.make("cut-run-2"),
        text: "Next for cut",
        nextSteps: steps("Next for cut"),
      });
      assert.equal(yield* Queue.size(ended), 0);
      const open = yield* openOffers;
      assert.include(open, "cut:Next for cut:1");
      assert.notInclude(open, "ended:Next for ended:1");
    }).pipe(Effect.scoped),
  );

  it.effect("drops offers of archived and deleted threads", () =>
    Effect.gen(function* () {
      const offers = yield* NextStepOffers.NextStepOffers;
      const sql = yield* SqlClient.SqlClient;
      for (const thread of ["archived", "deleted"]) {
        yield* insertThread(thread);
        yield* insertRun(thread, `${thread}-run-1`, 1);
        yield* offers.record({
          threadId: ThreadId.make(thread),
          runId: RunId.make(`${thread}-run-1`),
          steps: steps("Gone"),
        });
      }
      yield* sql`UPDATE orchestration_v2_projection_threads SET archived_at = ${at} WHERE thread_id = 'archived'`;
      yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at = ${at} WHERE thread_id = 'deleted'`;
      const open = yield* openOffers;
      assert.notInclude(open, "archived:Gone:1");
      assert.notInclude(open, "deleted:Gone:1");
    }),
  );
});

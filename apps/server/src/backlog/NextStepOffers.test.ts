import { assert, it } from "@effect/vitest";
import { RunId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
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
        activity: "edit",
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

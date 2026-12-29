import type { WorkflowRun, WorkflowStep } from "@t3tools/contracts/workflow";
import { workflowRunOutline } from "@t3tools/shared/workflowRunOutline";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

interface OutlineStepRow {
  readonly run_id: string;
  readonly kind: WorkflowStep["kind"];
  readonly status: WorkflowStep["status"];
  readonly attempts: number | bigint;
  readonly started_at: string;
  readonly ended_at: string | null;
}

/**
 * Gives each run of the live list its outline. An outline is kept until `changes` names its run,
 * so a list sent again reads the steps of only the runs that moved.
 */
export const make = Effect.fn("WorkflowRunOutlines.make")(function* (
  changes: PubSub.PubSub<string>,
) {
  const sql = yield* SqlClient.SqlClient;
  // Counts each run's changes: an outline read before a change is not kept past it.
  const changed = new Map<string, number>();
  const kept = new Map<string, { readonly change: number; readonly outline: string }>();
  const subscription = yield* PubSub.subscribe(changes);
  yield* Stream.fromSubscription(subscription).pipe(
    Stream.runForEach((runId) =>
      Effect.sync(() => changed.set(runId, (changed.get(runId) ?? 0) + 1)),
    ),
    Effect.forkScoped,
  );
  return Effect.fn("WorkflowRunOutlines.attach")(function* (runs: ReadonlyArray<WorkflowRun>) {
    const listed = new Set(runs.map((run) => run.runId));
    for (const runId of kept.keys()) if (!listed.has(runId)) kept.delete(runId);
    for (const runId of changed.keys()) if (!listed.has(runId)) changed.delete(runId);
    const asOf = new Map(
      runs
        .map((run) => [run.runId, changed.get(run.runId) ?? 0] as const)
        .filter(([runId, change]) => kept.get(runId)?.change !== change),
    );
    if (asOf.size > 0) {
      const rows = yield* sql<OutlineStepRow>`
        SELECT run_id, kind, status, attempts, started_at, ended_at FROM workflow_steps
        WHERE ${sql.in("run_id", [...asOf.keys()])} ORDER BY run_id, started_at, rowid
      `.pipe(Effect.orDie);
      const steps = Map.groupBy(rows, (row) => row.run_id);
      for (const [runId, change] of asOf) {
        const outline = workflowRunOutline(
          (steps.get(runId) ?? []).map((row) => ({
            kind: row.kind,
            status: row.status,
            attempts: Number(row.attempts),
            startedAt: row.started_at,
            endedAt: row.ended_at,
          })),
        );
        kept.set(runId, { change, outline });
      }
    }
    return runs.map((run) => {
      const outline = kept.get(run.runId)?.outline;
      return outline === undefined || outline === "" ? run : { ...run, outline };
    });
  });
});

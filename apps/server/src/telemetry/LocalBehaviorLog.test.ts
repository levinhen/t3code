import { assert, it } from "@effect/vitest";
import { RunId, ThreadId } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../persistence/Migrations.ts";
import * as LocalBehaviorLog from "./LocalBehaviorLog.ts";

const layer = LocalBehaviorLog.layer.pipe(
  Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
);

it.layer(layer)("LocalBehaviorLog", (it) => {
  it.effect("saves next-step activity as a next_steps event of its run", () =>
    Effect.gen(function* () {
      yield* runMigrations();
      const log = yield* LocalBehaviorLog.LocalBehaviorLog;
      const threadId = ThreadId.make("thread-1");
      const runId = RunId.make("run-1");
      yield* log.recordNextStepActivity({ threadId, runId, activity: "sent", step: 1 });
      yield* log.recordNextStepActivity({ threadId, runId, activity: "dismissed" });

      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql<{
        readonly event: string;
        readonly thread_id: string;
        readonly run_id: string;
        readonly data: string;
      }>`SELECT event, thread_id, run_id, data FROM fork_behavior_events ORDER BY id`;
      assert.deepStrictEqual(rows, [
        { event: "next_steps.sent", thread_id: threadId, run_id: runId, data: '{"step":1}' },
        { event: "next_steps.dismissed", thread_id: threadId, run_id: runId, data: "{}" },
      ]);
    }),
  );
});

import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { runMigrations } from "../persistence/Migrations.ts";
import * as FrequentModels from "./FrequentModels.ts";

const layer = FrequentModels.layer.pipe(
  Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
);

const NOW = Date.parse("2026-12-22T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

const startThreads = Effect.fn("startThreads")(function* (
  model: string,
  count: number,
  daysAgo: number,
  origin: { readonly createdBy: string; readonly creationSource: string } = {
    createdBy: "user",
    creationSource: "web",
  },
) {
  const sql = yield* SqlClient.SqlClient;
  const createdAt = DateTime.formatIso(DateTime.makeUnsafe(NOW - daysAgo * DAY_MS));
  const [instanceId, slug] = model.split(":");
  for (let index = 0; index < count; index += 1) {
    const threadId = `${model}-${daysAgo}-${origin.creationSource}-${index}`;
    const payload = JSON.stringify({
      ...origin,
      modelSelection: { instanceId, model: slug },
    });
    yield* sql`
      INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        created_at, updated_at, payload_json
      ) VALUES (
        ${threadId}, 'project', 'Thread', ${instanceId!}, 'full-access', 'default',
        ${createdAt}, ${createdAt}, ${payload}
      )
    `;
  }
});

it.effect("ranks models by the threads started on them, recent ones first", () =>
  Effect.gen(function* () {
    yield* runMigrations();
    yield* TestClock.setTime(NOW);
    yield* startThreads("claude:old-opus", 20, 28);
    yield* startThreads("claude:opus", 5, 1);
    yield* startThreads("agy:neon", 3, 1);
    yield* startThreads("cursor:grok", 4, 2, { createdBy: "agent", creationSource: "mcp" });
    yield* startThreads("claude:haiku", 50, 1, { createdBy: "agent", creationSource: "provider" });
    yield* startThreads("codex:luna", 50, 1, { createdBy: "system", creationSource: "server" });
    yield* startThreads("codex:ancient", 50, 200);

    const { read } = yield* FrequentModels.FrequentModels;
    expect((yield* read).map(({ instanceId, model }) => `${instanceId}:${model}`)).toEqual([
      "claude:opus",
      "cursor:grok",
      "agy:neon",
      "claude:old-opus",
    ]);
  }).pipe(Effect.provide(layer)),
);

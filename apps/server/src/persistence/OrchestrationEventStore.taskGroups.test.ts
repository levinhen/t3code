import { assert, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as OrchestrationEventStore from "./OrchestrationEventStore.ts";
import * as SqlitePersistence from "./Sqlite.ts";

const layerEventStore = OrchestrationEventStore.layer.pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory),
);
const occurredAt = "2026-12-03T00:00:00.000Z";
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const KINDS = ["thread", "project", "task_group", "legacy-thread"] as const;

function eventRow(ordinal: number) {
  const kind = KINDS[ordinal % KINDS.length]!;
  const streamId = `${kind}:${ordinal}`;
  return {
    event_id: `event:${ordinal}`,
    aggregate_kind: kind === "legacy-thread" ? "thread" : kind,
    stream_id: streamId,
    stream_version: 0,
    event_type:
      kind === "project"
        ? "project.created"
        : kind === "task_group"
          ? "task_group.deleted"
          : "provider-session.detached",
    occurred_at: occurredAt,
    command_id: null,
    causation_event_id: null,
    correlation_id: null,
    actor_kind: "server",
    payload_json: encodeJson(
      kind === "project"
        ? {
            projectId: streamId,
            title: "Task group fixture",
            workspaceRoot: "/tmp/task-group-fixture",
            defaultModelSelection: null,
            scripts: [],
            createdAt: occurredAt,
            updatedAt: occurredAt,
          }
        : kind === "task_group"
          ? { taskGroupId: streamId, deletedAt: occurredAt }
          : { providerSessionId: `session:${ordinal}`, detachedAt: occurredAt },
    ),
    metadata_json: "{}",
    application_event_version: kind === "legacy-thread" ? 1 : 2,
  };
}

// Enough interleaved events for several read pages, ending with a task_group event and then a
// legacy thread event that is not an application event.
const seedMixedEvents = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{
    readonly sequence: number;
    readonly aggregate_kind: string;
    readonly event_type: string;
    readonly application_event_version: number;
    readonly payload_json: string;
  }>`
    INSERT INTO orchestration_events ${sql.insert(Arr.makeBy(1_400, eventRow))}
    RETURNING sequence, aggregate_kind, event_type, application_event_version, payload_json
  `;
});

const isApplicationRow = (row: { aggregate_kind: string; application_event_version: number }) =>
  row.aggregate_kind !== "thread" || row.application_event_version === 2;

it.effect("pages task_group events in sequence order between project and thread events", () =>
  Effect.gen(function* () {
    const store = yield* OrchestrationEventStore.OrchestrationEventStore;
    const rows = yield* seedMixedEvents;
    const afterSequence = rows[9]!.sequence;
    const throughSequence = rows[1_390]!.sequence;
    const expected = rows.filter(
      (row) =>
        isApplicationRow(row) && row.sequence > afterSequence && row.sequence <= throughSequence,
    );

    const replay = yield* store
      .readApplicationEvents({ afterSequence, throughSequence })
      .pipe(Stream.runCollect);

    assert.deepEqual(
      replay.map((stored) => [
        stored.sequence,
        "event" in stored ? stored.event.type : stored.type,
      ]),
      expected.map((row) => [row.sequence, row.event_type]),
    );
  }).pipe(Effect.provide(Layer.fresh(layerEventStore))),
);

it.effect("counts task_group events in replay stats", () =>
  Effect.gen(function* () {
    const store = yield* OrchestrationEventStore.OrchestrationEventStore;
    const rows = yield* seedMixedEvents;
    const afterSequence = rows[9]!.sequence;
    const throughSequence = rows[1_390]!.sequence;
    const expected = rows.filter(
      (row) =>
        isApplicationRow(row) && row.sequence > afterSequence && row.sequence <= throughSequence,
    );

    assert.deepEqual(yield* store.getReplayStats({ afterSequence, throughSequence }), {
      eventCount: expected.length,
      rawPayloadBytes: expected.reduce((total, row) => total + row.payload_json.length, 0),
    });
  }).pipe(Effect.provide(Layer.fresh(layerEventStore))),
);

it.effect("returns a task_group event's sequence as the application high-water mark", () =>
  Effect.gen(function* () {
    const store = yield* OrchestrationEventStore.OrchestrationEventStore;
    const rows = yield* seedMixedEvents;
    const newest = rows.findLast(isApplicationRow)!;

    assert.equal(newest.aggregate_kind, "task_group");
    assert.isAbove(rows.at(-1)!.sequence, newest.sequence);
    assert.equal(yield* store.latestApplicationSequence, newest.sequence);
  }).pipe(Effect.provide(Layer.fresh(layerEventStore))),
);

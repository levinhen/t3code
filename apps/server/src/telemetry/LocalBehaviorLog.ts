// The user's own interactions with T3 Code features, saved in fork_behavior_events for them to
// analyze. Nothing here is sent anywhere, so it is not gated by T3CODE_TELEMETRY_ENABLED.
import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { BehaviorLogRecordInput } from "@t3tools/contracts/behaviorLog";
import type { NextStepActivityInput } from "@t3tools/contracts/orchestrationV2";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

export interface BehaviorEvent {
  /** `<feature>.<action>`, such as `next_steps.sent`. */
  readonly event: string;
  readonly threadId: ThreadId | null;
  readonly runId: RunId | null;
  readonly data: Readonly<Record<string, unknown>>;
}

export class LocalBehaviorLog extends Context.Service<
  LocalBehaviorLog,
  {
    /** Never fails: a lost record must not break the action it describes. */
    readonly record: (event: BehaviorEvent) => Effect.Effect<void>;
    readonly recordNextStepActivity: (input: NextStepActivityInput) => Effect.Effect<void>;
    /** A feature use a client reports, from the closed list of `BehaviorLogEvent` names. */
    readonly recordClientEvent: (input: BehaviorLogRecordInput) => Effect.Effect<void>;
  }
>()("t3/telemetry/LocalBehaviorLog") {}

const encodeData = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const record = Effect.fn("LocalBehaviorLog.record")(function* (event: BehaviorEvent) {
    const createdAt = DateTime.formatIso(yield* DateTime.now);
    yield* encodeData(event.data).pipe(
      Effect.flatMap(
        (data) =>
          sql`INSERT INTO fork_behavior_events ${sql.insert({
            created_at: createdAt,
            event: event.event,
            thread_id: event.threadId,
            run_id: event.runId,
            data,
          })}`,
      ),
      Effect.ignoreCause({ log: true }),
    );
  });
  const recordNextStepActivity = Effect.fn("LocalBehaviorLog.recordNextStepActivity")(
    (input: NextStepActivityInput) =>
      record({
        event: `next_steps.${input.activity}`,
        threadId: input.threadId,
        runId: input.runId,
        data: input.step === undefined ? {} : { step: input.step },
      }),
  );
  const recordClientEvent = Effect.fn("LocalBehaviorLog.recordClientEvent")(
    (input: BehaviorLogRecordInput) =>
      record({
        event: input.event,
        threadId: input.threadId ?? null,
        runId: null,
        data: input.data ?? {},
      }),
  );
  return LocalBehaviorLog.of({ record, recordNextStepActivity, recordClientEvent });
});

export const layer = Layer.effect(LocalBehaviorLog, make);

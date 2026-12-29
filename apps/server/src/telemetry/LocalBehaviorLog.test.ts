import { assert, expect, it } from "@effect/vitest";
import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { BehaviorLogRecordInput } from "@t3tools/contracts/behaviorLog";
import { WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as RpcTest from "effect/rpc/RpcTest";
import * as SqlClient from "effect/sql/SqlClient";

import * as RpcAuthorization from "../auth/RpcAuthorization.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as LocalBehaviorLog from "./LocalBehaviorLog.ts";

const layer = LocalBehaviorLog.layer.pipe(
  Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
);

const savedEvents = (events: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<{
      readonly event: string;
      readonly thread_id: string | null;
      readonly run_id: string | null;
      readonly data: string;
    }>`SELECT event, thread_id, run_id, data FROM fork_behavior_events WHERE ${sql.in("event", events)} ORDER BY id`;
  });

const recordOnlyGroup = WsRpcGroup.omit(
  ...[...WsRpcGroup.requests.keys()].filter(
    (
      tag,
    ): tag is Exclude<
      keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES,
      typeof WS_METHODS.behaviorLogRecord
    > => tag !== WS_METHODS.behaviorLogRecord,
  ),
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

      const rows = yield* savedEvents(["next_steps.sent", "next_steps.dismissed"]);
      assert.deepStrictEqual(rows, [
        { event: "next_steps.sent", thread_id: threadId, run_id: runId, data: '{"step":1}' },
        { event: "next_steps.dismissed", thread_id: threadId, run_id: runId, data: "{}" },
      ]);
    }),
  );

  it.effect("saves a client's feature use under its own name, with its thread and details", () =>
    Effect.gen(function* () {
      yield* runMigrations();
      const log = yield* LocalBehaviorLog.LocalBehaviorLog;
      const threadId = ThreadId.make("thread-2");
      yield* log.recordClientEvent({
        event: "quote_elsewhere.inserted",
        threadId,
        data: { kind: "cite_here" },
      });
      yield* log.recordClientEvent({ event: "status_page.opened" });

      const rows = yield* savedEvents(["quote_elsewhere.inserted", "status_page.opened"]);
      assert.deepStrictEqual(rows, [
        {
          event: "quote_elsewhere.inserted",
          thread_id: threadId,
          run_id: null,
          data: '{"kind":"cite_here"}',
        },
        { event: "status_page.opened", thread_id: null, run_id: null, data: "{}" },
      ]);
    }),
  );

  it.effect("records over RPC only for a session that may operate threads", () =>
    Effect.gen(function* () {
      yield* runMigrations();
      const log = yield* LocalBehaviorLog.LocalBehaviorLog;
      const handler = recordOnlyGroup.toLayerHandler(
        WS_METHODS.behaviorLogRecord,
        log.recordClientEvent,
      );
      const reader = yield* RpcTest.makeClient(recordOnlyGroup).pipe(
        Effect.provide(Layer.merge(handler, RpcAuthorization.layer([AuthOrchestrationReadScope]))),
      );
      expect(
        yield* reader[WS_METHODS.behaviorLogRecord]({ event: "workflows_page.opened" }).pipe(
          Effect.flip,
        ),
      ).toMatchObject({
        _tag: "EnvironmentAuthorizationError",
        requiredPermission: AuthOrchestrationOperateScope,
      });
      assert.deepStrictEqual(yield* savedEvents(["workflows_page.opened"]), []);

      const operator = yield* RpcTest.makeClient(recordOnlyGroup).pipe(
        Effect.provide(
          Layer.merge(
            handler,
            RpcAuthorization.layer([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]),
          ),
        ),
      );
      yield* operator[WS_METHODS.behaviorLogRecord]({ event: "workflows_page.opened" });
      assert.deepStrictEqual(yield* savedEvents(["workflows_page.opened"]), [
        { event: "workflows_page.opened", thread_id: null, run_id: null, data: "{}" },
      ]);
    }).pipe(Effect.scoped),
  );
});

it("the record RPC takes only listed event names and small details", () => {
  assert.strictEqual(
    WsRpcGroup.requests.get(WS_METHODS.behaviorLogRecord)?.payloadSchema,
    BehaviorLogRecordInput,
  );
  const decode = Schema.decodeUnknownExit(BehaviorLogRecordInput);
  assert.isTrue(
    Exit.isSuccess(decode({ event: "status_page.card_acted", data: { action: "open" } })),
  );
  assert.isTrue(Exit.isFailure(decode({ event: "made_up.event" })));
  assert.isTrue(Exit.isFailure(decode({ event: "next_steps.sent" })));
  assert.isTrue(
    Exit.isFailure(decode({ event: "status_page.opened", data: { note: "x".repeat(201) } })),
  );
  assert.isTrue(
    Exit.isFailure(
      decode({
        event: "status_page.opened",
        data: Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`key${index}`, index])),
      }),
    ),
  );
  assert.isTrue(Exit.isFailure(decode({ event: "status_page.opened", data: { nested: {} } })));
});

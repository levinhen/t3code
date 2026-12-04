import { assert, it } from "@effect/vitest";
import { MessageId, ProviderDriverKind, ProviderTurnId, ThreadId } from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ProviderCommitBatch from "./ProviderCommitBatch.ts";

const driver = ProviderDriverKind.make("codex");
function event(index: number, text = `delta:${index}`): ProviderAdapter.ProviderAdapterV2Event {
  const threadId = ThreadId.make("single-thread");
  const now = DateTime.makeUnsafe("2026-11-03T00:00:00Z");
  return {
    type: "message.updated",
    driver,
    message: {
      id: MessageId.make(`message:${index}`),
      threadId,
      runId: null,
      nodeId: null,
      createdBy: "agent",
      creationSource: "provider",
      role: "assistant",
      text,
      attachments: [],
      streaming: true,
      createdAt: now,
      updatedAt: now,
    },
  };
}
function snapshot(id: string, text: string, threadId = "single-thread") {
  const base = event(0, text);
  return base.type === "message.updated"
    ? {
        ...base,
        message: { ...base.message, id: MessageId.make(id), threadId: ThreadId.make(threadId) },
      }
    : base;
}
const control: ProviderAdapter.ProviderAdapterV2Event = {
  type: "background_work.updated",
  driver,
  providerTurnId: ProviderTurnId.make("turn"),
  pending: false,
};

const recordBatches = Effect.fn("test.recordProviderBatches")(function* (
  beforeCommit: Effect.Effect<void> = Effect.void,
  isViewed?: (threadId: string) => boolean,
  linger?: number,
) {
  const output = yield* Queue.unbounded<ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>>();
  let current: ProviderAdapter.ProviderAdapterV2Event[] = [];
  const coordinator = yield* ProviderCommitBatch.make(
    (work) =>
      Effect.gen(function* () {
        yield* beforeCommit;
        current = [];
        yield* work;
        if (current.length > 0) yield* Queue.offer(output, current);
      }),
    true,
    undefined,
    isViewed,
    linger,
  );
  const process = (raw: ProviderAdapter.ProviderAdapterV2Event) =>
    raw.type === "background_work.updated"
      ? Queue.offer(output, [raw]).pipe(Effect.asVoid)
      : Effect.sync(() => {
          current.push(raw);
        });
  return { ...coordinator, process, output };
});

it.effect("publishes preceding snapshots before a control", () =>
  Effect.gen(function* () {
    const recorder = yield* recordBatches();
    const input = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
    const consumer = yield* recorder
      .consume(Stream.fromQueue(input), recorder.process, Effect.succeed(true))
      .pipe(Effect.forkScoped);
    yield* Queue.offer(input, event(1));
    assert.deepEqual(yield* Queue.take(recorder.output), [event(1)]);
    yield* Queue.offer(input, event(2));
    yield* Queue.offer(input, control);
    assert.deepEqual(yield* Queue.take(recorder.output), [event(2)]);
    assert.deepEqual(yield* Queue.take(recorder.output), [control]);
    yield* Fiber.join(consumer);
  }),
);

it.effect("publishes isolated snapshots without advancing the clock", () =>
  Effect.gen(function* () {
    const recorder = yield* recordBatches();
    const input = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
    const pulled = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
    yield* recorder
      .consume(
        Stream.fromQueue(input).pipe(Stream.tap((raw) => Queue.offer(pulled, raw))),
        recorder.process,
        Effect.succeed(false),
      )
      .pipe(Effect.forkScoped);
    for (const raw of [event(1), event(2)]) {
      yield* Queue.offer(input, raw);
      yield* Queue.take(pulled);
      yield* TestClock.adjust(0);
      const published = yield* Queue.poll(recorder.output);
      assert.equal(published._tag, "Some");
      if (published._tag === "Some") assert.deepEqual(published.value, [raw]);
    }
  }),
);

it.effect("bounds transactions by count and bytes, including the final partial group", () =>
  Effect.gen(function* () {
    const workloads = [
      { events: Array.from({ length: 129 }, (_, index) => event(index)) },
      { events: [event(0), event(1, "x".repeat(1024 * 1024)), event(2)] },
      {
        events: [event(0, "x".repeat(600_000)), event(1, "y".repeat(600_000)), event(2)],
      },
    ];
    for (const { events } of workloads) {
      const recorder = yield* recordBatches();
      const pulled = yield* Deferred.make<void>();
      let arrivals = 0;
      const consumer = yield* recorder
        .consume(
          Stream.fromArray(events).pipe(
            Stream.tap(() =>
              ++arrivals === events.length ? Deferred.succeed(pulled, undefined) : Effect.void,
            ),
          ),
          recorder.process,
          Effect.succeed(false),
        )
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Deferred.await(pulled);
      yield* TestClock.adjust(0);
      yield* recorder.barrier(Effect.void);
      yield* Fiber.join(consumer);
      const batches = yield* Queue.takeAll(recorder.output);
      assert.isTrue(batches.every((batch) => batch.length <= 64));
      if (events.length === 129) assert.isTrue(batches.some((batch) => batch.length > 1));
      assert.isTrue(
        batches.every(
          (batch) =>
            batch.length === 1 ||
            batch.reduce((bytes, raw) => bytes + Buffer.byteLength(JSON.stringify(raw)), 0) <=
              1024 * 1024,
        ),
      );
      assert.deepEqual(batches.flat(), events);
    }
  }),
);

it.effect("keeps updates immediate and ordered when batching is disabled", () =>
  Effect.gen(function* () {
    const seen: ProviderAdapter.ProviderAdapterV2Event[] = [];
    const coordinator = yield* ProviderCommitBatch.make(() => Effect.die("must not batch"), false);
    yield* coordinator.consume(
      Stream.make(event(1), control, event(2)),
      (raw) =>
        Effect.sync(() => {
          seen.push(raw);
        }),
      Effect.succeed(false),
    );
    assert.deepEqual(seen, [event(1), control, event(2)]);
  }),
);

it.effect.each([
  { streams: 1, updates: 10 },
  { streams: 10, updates: 1 },
  { streams: 10, updates: 10 },
])(
  "shares bounded transactions across $streams streams with $updates updates each",
  ({ streams, updates }) =>
    Effect.gen(function* () {
      const coordinator = yield* recordBatches();
      const inputs = yield* Effect.forEach(Array.from({ length: streams }), () =>
        Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>(),
      );
      const pulled = yield* Deferred.make<void>();
      let arrivals = 0;
      const consumers = yield* Effect.forEach(inputs, (input) =>
        coordinator
          .consume(
            Stream.fromQueue(input).pipe(
              Stream.tap(() => {
                arrivals++;
                return arrivals === streams * updates
                  ? Deferred.succeed(pulled, undefined)
                  : Effect.void;
              }),
            ),
            coordinator.process,
            Effect.succeed(true),
          )
          .pipe(Effect.forkScoped({ startImmediately: true })),
      );
      for (let n = 0; n < updates; n++) {
        for (let stream = 0; stream < streams; stream++)
          yield* Queue.offer(inputs[stream]!, event(stream * updates + n));
      }
      yield* Deferred.await(pulled);
      yield* TestClock.adjust(0);

      yield* coordinator.barrier(Effect.void);
      const batches: Array<ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>> = [];
      let count = 0;
      while (count < streams * updates) {
        const batch = yield* Queue.take(coordinator.output);
        batches.push(batch);
        count += batch.length;
      }
      assert.deepEqual(
        batches.map((batch) => batch.length),
        streams * updates > 64 ? [64, 36] : [10],
      );
      assert.equal(
        new Set(
          batches
            .flat()
            .flatMap((raw) => (raw.type === "message.updated" ? [raw.message.text] : [])),
        ).size,
        streams * updates,
      );
      for (const input of inputs) yield* Queue.offer(input, control);
      yield* Effect.forEach(consumers, Fiber.join);
    }),
);

it.effect("does not hold the shared worker while one consumer checks background work", () =>
  Effect.gen(function* () {
    const checking = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const coordinator = yield* ProviderCommitBatch.make((work) => work, true);
    const consumer = yield* coordinator
      .consume(
        Stream.make(control),
        () => Effect.void,
        Deferred.succeed(checking, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.as(true),
        ),
      )
      .pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Deferred.await(checking);
    assert.equal(
      yield* coordinator.barrier(Effect.succeed("another run can commit")),
      "another run can commit",
    );
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(consumer);
  }),
);

it.effect.each(["job", "commit"] as const)(
  "isolates a %s failure at its transaction boundary",
  (mode) =>
    Effect.gen(function* () {
      const coordinator = yield* ProviderCommitBatch.make(
        (work) =>
          mode === "commit"
            ? work.pipe(
                Effect.andThen(
                  Effect.fail(new ProviderCommitBatch.CommitBatchError({ cause: "COMMIT failed" })),
                ),
              )
            : work,
        true,
      );
      const inputs = yield* Effect.forEach([0, 1], () =>
        Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>(),
      );
      const consumers = yield* Effect.forEach(inputs, (input, index) =>
        coordinator
          .consume(
            Stream.fromQueue(input),
            () => (mode === "job" && index === 1 ? Effect.fail("invalid update") : Effect.void),
            Effect.succeed(true),
          )
          .pipe(Effect.exit, Effect.forkScoped({ startImmediately: true })),
      );
      for (const input of inputs) yield* Queue.offer(input, event(0));
      yield* TestClock.adjust(0);
      yield* coordinator.barrier(Effect.void);
      assert.isTrue(Exit.isFailure(yield* Fiber.join(consumers[1]!)));
      if (mode === "commit") assert.isTrue(Exit.isFailure(yield* Fiber.join(consumers[0]!)));
      else {
        assert.isUndefined(consumers[0]!.pollUnsafe());
        yield* Queue.offer(inputs[0]!, control);
        assert.isTrue(Exit.isSuccess(yield* Fiber.join(consumers[0]!)));
      }
      assert.equal(yield* coordinator.barrier(Effect.succeed("recovered")), "recovered");
      assert.deepEqual(
        yield* coordinator.barrier(Effect.fail("original error")).pipe(Effect.exit),
        Exit.fail("original error"),
      );
    }),
);

it.effect("keeps a transaction failure when rolling back one failed snapshot", () =>
  Effect.gen(function* () {
    const transactionError = new ProviderCommitBatch.CommitBatchError({ cause: "ROLLBACK failed" });
    const coordinator = yield* ProviderCommitBatch.make(
      (work) => work.pipe(Effect.mapError(() => transactionError)),
      true,
    );
    const exit = yield* coordinator
      .consume(
        Stream.concat(Stream.make(event(1)), Stream.never),
        () => Effect.fail("invalid snapshot"),
        Effect.succeed(false),
      )
      .pipe(Effect.exit);
    assert.isTrue(Exit.isFailure(exit));
    if (Exit.isFailure(exit)) assert.strictEqual(Cause.squash(exit.cause), transactionError);
  }),
);

it.effect(
  "allows a command holding the thread lock to commit while a provider control waits for it",
  () =>
    Effect.gen(function* () {
      const coordinator = yield* ProviderCommitBatch.make((work) => work, true);
      const locks = yield* KeyedLock.make<ThreadId>();
      const threadId = ThreadId.make("locked-thread");
      const held = yield* Deferred.make<void>();
      const waiting = yield* Deferred.make<void>();
      const committed = yield* Deferred.make<void>();
      const command = yield* locks
        .withLock(
          threadId,
          Deferred.succeed(held, undefined).pipe(
            Effect.andThen(Deferred.await(waiting)),
            Effect.andThen(coordinator.barrier(Deferred.succeed(committed, undefined))),
          ),
        )
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Deferred.await(held);
      const consumer = yield* coordinator
        .consume(
          Stream.make(control),
          () =>
            Deferred.succeed(waiting, undefined).pipe(
              Effect.andThen(locks.withLock(threadId, Effect.void)),
            ),
          Effect.succeed(true),
        )
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Deferred.await(waiting);
      yield* TestClock.adjust(0);
      assert.isTrue(yield* Deferred.isDone(committed));
      yield* Fiber.join(command);
      yield* Fiber.join(consumer);
    }),
);

it.effect.each([false, true])(
  "batches work accumulated behind a busy writer with cancellation=%s",
  (cancel) =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let first = true;
      const recorder = yield* recordBatches(
        Effect.gen(function* () {
          if (!first) return;
          first = false;
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(release);
        }),
      );
      const leading = yield* recorder
        .consume(Stream.make(event(-1)), recorder.process, Effect.succeed(false))
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Deferred.await(started);
      const pulled = yield* Deferred.make<void>();
      let arrivals = 0;
      const consumers = yield* Effect.forEach(Array.from({ length: 10 }), (_, index) =>
        recorder
          .consume(
            Stream.make(event(index)).pipe(
              Stream.tap(() =>
                ++arrivals === 10 ? Deferred.succeed(pulled, undefined) : Effect.void,
              ),
            ),
            recorder.process,
            Effect.succeed(false),
          )
          .pipe(Effect.forkScoped({ startImmediately: true })),
      );
      yield* Deferred.await(pulled);
      yield* TestClock.adjust(0);
      if (cancel) yield* Fiber.interrupt(consumers[0]!);
      assert.equal(yield* Queue.size(recorder.output), 0);
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(leading);
      yield* Effect.forEach(consumers.slice(cancel ? 1 : 0), Fiber.join);
      assert.deepEqual(yield* Queue.takeAll(recorder.output), [
        [event(-1)],
        Array.from({ length: cancel ? 9 : 10 }, (_, index) => event(index + (cancel ? 1 : 0))),
      ]);
    }),
);

it.effect.each(["none", "writer", "snapshots"] as const)(
  "runs another stream's control during a busy commit; splits slow backlogs only for a write waiting on the writer (%s)",
  (waitingOn) =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let first = true;
      const recorder = yield* recordBatches(
        Effect.gen(function* () {
          if (!first) return;
          first = false;
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(release);
        }),
      );
      const leading = yield* recorder
        .consume(Stream.make(event(-1)), recorder.process, Effect.succeed(false))
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Deferred.await(started);
      yield* recorder.consume(Stream.make(control), recorder.process, Effect.succeed(true));
      assert.deepEqual(yield* Queue.takeAll(recorder.output), [[control]]);

      const pulled = yield* Deferred.make<void>();
      const backlog = [event(0), event(1), event(2)];
      const slow = yield* recorder
        .consume(
          Stream.fromArray(backlog).pipe(
            Stream.tap((raw) =>
              raw === backlog.at(-1) ? Deferred.succeed(pulled, undefined) : Effect.void,
            ),
          ),
          (raw) => recorder.process(raw).pipe(Effect.andThen(TestClock.adjust("100 millis"))),
          Effect.succeed(false),
        )
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Deferred.await(pulled);
      yield* TestClock.adjust(0);
      // An unrelated write stands in for one waiting on the writer the batch holds.
      const writerFree = yield* Deferred.make<void>();
      const write = yield* recorder
        .barrier(
          waitingOn === "writer" ? Deferred.await(writerFree) : Effect.void,
          waitingOn === "snapshots" ? ["single-thread"] : ["other-thread"],
        )
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(leading);
      yield* Fiber.join(slow);
      yield* Deferred.succeed(writerFree, undefined);
      yield* Fiber.join(write);
      assert.deepEqual(
        yield* Queue.takeAll(recorder.output),
        // A write still waiting on its own thread's snapshots gains nothing from a shorter batch.
        waitingOn !== "writer"
          ? [[event(-1)], backlog]
          : [[event(-1)], ...backlog.map((raw) => [raw])],
      );
    }),
);

it.effect("splits a slow batch once a waiting write's own snapshot has run", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    let first = true;
    const recorder = yield* recordBatches(
      Effect.gen(function* () {
        if (!first) return;
        first = false;
        yield* Deferred.succeed(started, undefined);
        yield* Deferred.await(release);
      }),
    );
    const leading = yield* recorder
      .consume(Stream.make(event(-1)), recorder.process, Effect.succeed(false))
      .pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Deferred.await(started);
    const own = snapshot("a", "a", "thread-a");
    const others = [0, 1, 2, 3].map((index) => snapshot(`b${index}`, "b", "thread-b"));
    const pulled = yield* Deferred.make<void>();
    const slow = yield* recorder
      .consume(
        Stream.fromArray([own, ...others]).pipe(
          Stream.tap((raw) =>
            raw === others.at(-1) ? Deferred.succeed(pulled, undefined) : Effect.void,
          ),
        ),
        (raw) => recorder.process(raw).pipe(Effect.andThen(TestClock.adjust("100 millis"))),
        Effect.succeed(false),
      )
      .pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Deferred.await(pulled);
    yield* TestClock.adjust(0);
    const write = yield* recorder
      .barrier(Queue.offer(recorder.output, [control]), ["thread-a"])
      .pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(leading);
    yield* Fiber.join(write);
    yield* Fiber.join(slow);
    assert.deepEqual(yield* Queue.takeAll(recorder.output), [
      [event(-1)],
      [own],
      [control],
      others,
    ]);
  }),
);

const blockFirstCommit = Effect.gen(function* () {
  const started = yield* Deferred.make<void>();
  const release = yield* Deferred.make<void>();
  let first = true;
  const block = Effect.gen(function* () {
    if (!first) return;
    first = false;
    yield* Deferred.succeed(started, undefined);
    yield* Deferred.await(release);
  });
  return { started, release, block };
});

it.effect.each([
  { keys: ["a", "b", "a", "b", "a", "b"], kept: [0, 4, 5] },
  // A first appearance between two snapshots of an entity keeps the earlier snapshot.
  { keys: ["a", "b", "a", "b", "c", "a", "b"], kept: [0, 2, 3, 4, 5, 6] },
])("combines superseded snapshots queued behind a busy commit: $keys", ({ keys, kept }) =>
  Effect.gen(function* () {
    const writer = yield* blockFirstCommit;
    const recorder = yield* recordBatches(writer.block);
    const leading = yield* recorder
      .consume(Stream.make(event(-1)), recorder.process, Effect.succeed(false))
      .pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Deferred.await(writer.started);
    const snapshots = keys.map((key, index) => snapshot(key, `${key}:${index}`));
    const pulled = yield* Deferred.make<void>();
    const consumer = yield* recorder
      .consume(
        Stream.fromIterable(snapshots).pipe(
          Stream.tap((raw) =>
            raw === snapshots.at(-1) ? Deferred.succeed(pulled, undefined) : Effect.void,
          ),
        ),
        recorder.process,
        Effect.succeed(false),
      )
      .pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Deferred.await(pulled);
    yield* TestClock.adjust(0);
    yield* Deferred.succeed(writer.release, undefined);
    yield* Fiber.join(leading);
    yield* Fiber.join(consumer);
    assert.deepEqual(yield* Queue.takeAll(recorder.output), [
      [event(-1)],
      kept.map((index) => snapshots[index]!),
    ]);
  }),
);

it.effect("makes streams wait to read more once the shared backlog is full", () =>
  Effect.gen(function* () {
    const writer = yield* blockFirstCommit;
    const recorder = yield* recordBatches(writer.block);
    const leading = yield* recorder
      .consume(Stream.make(event(-1)), recorder.process, Effect.succeed(false))
      .pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Deferred.await(writer.started);
    let arrivals = 0;
    const streams = Array.from({ length: 5 }, (_, stream) =>
      Array.from({ length: 64 }, (_, n) => snapshot(`${stream}:${n}`, `${stream}:${n}`)),
    );
    const consumers = yield* Effect.forEach(streams, (snapshots) =>
      recorder
        .consume(
          Stream.fromIterable(snapshots).pipe(
            Stream.tap(() =>
              Effect.sync(() => {
                arrivals++;
              }),
            ),
          ),
          recorder.process,
          Effect.succeed(false),
        )
        .pipe(Effect.forkScoped({ startImmediately: true })),
    );
    yield* TestClock.adjust(0);
    // 256 queued, plus at most one read per stream waiting for room.
    assert.isAtMost(arrivals, 256 + streams.length);
    yield* Deferred.succeed(writer.release, undefined);
    yield* Fiber.join(leading);
    yield* Effect.forEach(consumers, Fiber.join, { discard: true });
    assert.lengthOf((yield* Queue.takeAll(recorder.output)).flat(), 1 + 5 * 64);
  }),
);

it.effect.each([false, true])(
  "orders a backlog by focus, thread kind and a finishing control with starved=%s",
  (starved) =>
    Effect.gen(function* () {
      const writer = yield* blockFirstCommit;
      const recorder = yield* recordBatches(writer.block, (threadId) => threadId === "focused");
      const leading = yield* recorder
        .consume(Stream.make(event(-1)), recorder.process, Effect.succeed(false))
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Deferred.await(writer.started);
      const streams = [
        { name: "subagent", delegated: true, finishing: false },
        { name: "main", delegated: false, finishing: false },
        { name: "finishing", delegated: false, finishing: true },
        { name: "focused", delegated: false, finishing: false },
      ];
      const pulled = yield* Deferred.make<void>();
      let arrivals = 0;
      const consumers = yield* Effect.forEach(streams, ({ name, delegated, finishing }) =>
        recorder
          .consume(
            // Open streams, so only the control marks a stream as finishing; EOF would too.
            Stream.concat(
              Stream.make(snapshot(name, name, name), ...(finishing ? [control] : [])),
              Stream.never,
            ).pipe(
              Stream.tap(() =>
                ++arrivals === streams.length + 1
                  ? Deferred.succeed(pulled, undefined)
                  : Effect.void,
              ),
            ),
            recorder.process,
            Effect.succeed(false),
            Effect.succeed(true),
            { threadId: name, delegated },
          )
          .pipe(Effect.forkScoped({ startImmediately: true })),
      );
      yield* Deferred.await(pulled);
      yield* TestClock.adjust(starved ? "30 seconds" : 0);
      yield* Deferred.succeed(writer.release, undefined);
      yield* Fiber.join(leading);
      const outputs = yield* Queue.takeN(recorder.output, 3);
      yield* Effect.forEach(consumers, Fiber.interrupt, { discard: true });
      // Waiting 30 seconds ranks a subagent like a main thread.
      const order = starved
        ? ["focused", "finishing", "subagent", "main"]
        : ["focused", "finishing", "main", "subagent"];
      assert.deepEqual(Array.from(outputs), [
        [event(-1)],
        order.map((name) => snapshot(name, name, name)),
        [control],
      ]);
    }),
);

it.effect.each(["failure", "stop"] as const)(
  "flushes the prefix and respects a source %s barrier",
  (mode) =>
    Effect.gen(function* () {
      const seen: ProviderAdapter.ProviderAdapterV2Event[] = [];
      const coordinator = yield* ProviderCommitBatch.make((work) => work, true);
      const source =
        mode === "failure"
          ? Stream.concat(Stream.make(event(1), event(2)), Stream.fail("provider failed"))
          : Stream.make(event(1), control, event(2));
      const exit = yield* coordinator
        .consume(
          source,
          (raw) =>
            Effect.sync(() => {
              seen.push(raw);
            }),
          Effect.succeed(mode === "stop"),
        )
        .pipe(Effect.exit);
      assert.deepEqual(seen, mode === "failure" ? [event(1), event(2)] : [event(1), control]);
      assert.equal(Exit.isFailure(exit), mode === "failure");
      assert.equal(
        yield* coordinator.barrier(Effect.succeed("still available")),
        "still available",
      );
    }),
);

it.effect("does not force a separate commit for every consumer that ends", () =>
  Effect.gen(function* () {
    const pulled = yield* Deferred.make<void>();
    let arrivals = 0;
    const coordinator = yield* recordBatches();
    for (let index = 0; index < 10; index++) {
      yield* coordinator
        .consume(
          Stream.make(event(index)).pipe(
            Stream.tap(() =>
              ++arrivals === 10 ? Deferred.succeed(pulled, undefined) : Effect.void,
            ),
          ),
          coordinator.process,
          Effect.succeed(false),
        )
        .pipe(Effect.forkScoped({ startImmediately: true }));
    }
    yield* Deferred.await(pulled);
    yield* TestClock.adjust(0);
    yield* coordinator.barrier(Effect.void);
    assert.deepEqual(
      (yield* Queue.takeAll(coordinator.output)).map((batch) => batch.length),
      [10],
    );
  }),
);

it.effect("settles calls made after the coordinator's scope closes", () =>
  Effect.gen(function* () {
    const coordinator = yield* ProviderCommitBatch.make((work) => work, true).pipe(Effect.scoped);
    const exit = yield* coordinator
      .barrier(Effect.die("must not execute after shutdown"))
      .pipe(Effect.exit);
    assert.isTrue(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause));
  }),
);

const linger = 1_000;
// The writer asks `isViewed` about queued snapshots' threads before it decides to wait, so `asked`
// completes once it has seen a snapshot of `threadId` waiting.
const watchWriter = (threadId: string) => {
  const asked = Deferred.makeUnsafe<void>();
  return {
    asked,
    isViewed: (candidate: string) => {
      if (candidate === threadId) Deferred.doneUnsafe(asked, Effect.void);
      return candidate === "viewed";
    },
  };
};
const thenOpen = (...events: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>) =>
  Stream.concat(Stream.fromIterable(events), Stream.never);

it.effect("lets unviewed snapshots linger, then commits only an entity's latest", () =>
  Effect.gen(function* () {
    const writer = watchWriter("single-thread");
    const recorder = yield* recordBatches(undefined, writer.isViewed, linger);
    const snapshots = [snapshot("a", "a:1"), snapshot("a", "a:2")];
    yield* recorder
      .consume(thenOpen(...snapshots), recorder.process, Effect.succeed(false))
      .pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Deferred.await(writer.asked);
    yield* TestClock.adjust(linger - 1);
    assert.equal(yield* Queue.size(recorder.output), 0);
    yield* TestClock.adjust(1);
    assert.deepEqual(yield* Queue.take(recorder.output), [snapshots[1]!]);
  }),
);

it.effect.each(["stream", "snapshot"] as const)(
  "commits at once when a client views the %s's thread, taking lingering snapshots along",
  (viewed) =>
    Effect.gen(function* () {
      const writer = watchWriter("other");
      const recorder = yield* recordBatches(undefined, writer.isViewed, linger);
      const lingering = snapshot("other", "other", "other");
      yield* recorder
        .consume(
          thenOpen(lingering),
          recorder.process,
          Effect.succeed(false),
          Effect.succeed(true),
          {
            threadId: "other",
            delegated: false,
          },
        )
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Deferred.await(writer.asked);
      assert.equal(yield* Queue.size(recorder.output), 0);
      // A parent's stream also carries its subagents' snapshots.
      const fresh = snapshot("fresh", "fresh", viewed === "snapshot" ? "viewed" : "subagent");
      yield* recorder
        .consume(thenOpen(fresh), recorder.process, Effect.succeed(false), Effect.succeed(true), {
          threadId: viewed === "stream" ? "viewed" : "parent",
          delegated: false,
        })
        .pipe(Effect.forkScoped({ startImmediately: true }));
      assert.sameDeepMembers([...(yield* Queue.take(recorder.output))], [lingering, fresh]);
    }),
);

it.effect.each(["control", "end", "failure"] as const)(
  "commits lingering snapshots at once before a %s",
  (next) =>
    Effect.gen(function* () {
      const writer = watchWriter("single-thread");
      const recorder = yield* recordBatches(undefined, writer.isViewed, linger);
      const input = yield* Queue.unbounded<
        ProviderAdapter.ProviderAdapterV2Event,
        string | Cause.Done
      >();
      const raw = snapshot("a", "a");
      yield* Queue.offer(input, raw);
      const consumer = yield* recorder
        .consume(Stream.fromQueue(input), recorder.process, Effect.succeed(true))
        .pipe(Effect.exit, Effect.forkScoped({ startImmediately: true }));
      yield* Deferred.await(writer.asked);
      yield* next === "control"
        ? Queue.offer(input, control)
        : next === "end"
          ? Queue.end(input)
          : Queue.fail(input, "provider failed");
      assert.equal(Exit.isFailure(yield* Fiber.join(consumer)), next === "failure");
      assert.deepEqual(
        yield* Queue.clear(recorder.output),
        next === "control" ? [[raw], [control]] : [[raw]],
      );
    }),
);

it.effect("commits the lingering snapshots a write waits on at once", () =>
  Effect.gen(function* () {
    const writer = watchWriter("thread-a");
    const recorder = yield* recordBatches(undefined, writer.isViewed, linger);
    const raw = snapshot("a", "a", "thread-a");
    yield* recorder
      .consume(thenOpen(raw), recorder.process, Effect.succeed(false))
      .pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Deferred.await(writer.asked);
    yield* TestClock.adjust(linger / 2);
    // Another thread's write neither waits for it nor flushes it.
    yield* recorder.barrier(Effect.void, ["thread-b"]);
    assert.equal(yield* Queue.size(recorder.output), 0);
    yield* recorder.barrier(Queue.offer(recorder.output, [control]), ["thread-a"]);
    assert.deepEqual(yield* Queue.clear(recorder.output), [[raw], [control]]);
  }),
);

it.effect.each([
  { streams: 1, each: 64 },
  { streams: 8, each: 32 },
])(
  "commits before the linger once $streams stream(s) queue $each snapshots each",
  ({ streams, each }) =>
    Effect.gen(function* () {
      const recorder = yield* recordBatches(undefined, undefined, linger);
      const pulled = yield* Queue.unbounded<void>();
      const inputs = yield* Effect.forEach(Array.from({ length: streams }), () =>
        Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>(),
      );
      yield* Effect.forEach(
        inputs,
        (input) =>
          recorder
            .consume(
              Stream.fromQueue(input).pipe(Stream.tap(() => Queue.offer(pulled, undefined))),
              recorder.process,
              Effect.succeed(false),
            )
            .pipe(Effect.forkScoped({ startImmediately: true })),
        { discard: true },
      );
      const offer = (from: number, to: number) =>
        Effect.forEach(
          inputs,
          (input, stream) =>
            Queue.offerAll(
              input,
              Array.from({ length: to - from }, (_, index) =>
                snapshot(`${stream}:${from + index}`, `${stream}:${from + index}`),
              ),
            ),
          { discard: true },
        );
      yield* offer(0, each - 1);
      yield* Queue.takeN(pulled, streams * (each - 1));
      yield* TestClock.adjust(0);
      assert.equal(yield* Queue.size(recorder.output), 0);
      yield* offer(each - 1, each);
      assert.lengthOf(yield* Queue.take(recorder.output), 64);
    }),
);

it.effect("commits lingering snapshots when the coordinator closes", () =>
  Effect.gen(function* () {
    const writer = watchWriter("single-thread");
    const scope = yield* Scope.make();
    const recorder = yield* recordBatches(undefined, writer.isViewed, linger).pipe(
      Scope.provide(scope),
    );
    const raw = snapshot("a", "a");
    yield* recorder
      .consume(thenOpen(raw), recorder.process, Effect.succeed(false))
      .pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Deferred.await(writer.asked);
    assert.equal(yield* Queue.size(recorder.output), 0);
    yield* Scope.close(scope, Exit.void);
    assert.deepEqual(yield* Queue.clear(recorder.output), [[raw]]);
  }),
);

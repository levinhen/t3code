import { expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as Designs from "./Designs.ts";

const layer = Designs.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory));

const input = (thread: string, name = "pricing-page") => ({
  threadId: ThreadId.make(thread),
  name,
  originThreadId: null,
});

it.effect("gives each design its own folder, whatever the case of its name", () =>
  Effect.gen(function* () {
    const designs = yield* Designs.Designs;
    const first = yield* designs.create(input("one"));
    const second = yield* designs.create(input("two", "Pricing-Page"));
    const third = yield* designs.create(input("three"));
    expect([first.folder, second.folder, third.folder]).toEqual([
      "design/pricing-page",
      "design/Pricing-Page-2",
      "design/pricing-page-3",
    ]);
  }).pipe(Effect.provide(layer)),
);

it.effect("sends the list again after each change, newest design first", () =>
  Effect.gen(function* () {
    const designs = yield* Designs.Designs;
    yield* designs.create(input("one"));
    const lists = yield* designs.subscribe().pipe(
      Stream.map((snapshot) =>
        snapshot.designs.map(({ threadId, steps }) => [threadId, steps.map(({ _tag }) => _tag)]),
      ),
      Stream.take(3),
      Stream.runCollect,
      Effect.forkChild({ startImmediately: true }),
    );
    yield* TestClock.adjust("1 minute");
    yield* designs.create(input("two", "landing"));
    yield* TestClock.adjust("1 minute");
    yield* designs.addStep({
      threadId: ThreadId.make("one"),
      step: { _tag: "Round", round: 1, from: "brief", letters: [], words: "" },
    });
    const last = (yield* Fiber.join(lists)).at(-1);
    expect(last).toEqual([
      ["two", []],
      ["one", ["Round"]],
    ]);
  }).pipe(Effect.provide(layer)),
);

it.effect("keeps steps in order and refuses one for a thread without a design", () =>
  Effect.gen(function* () {
    const designs = yield* Designs.Designs;
    const threadId = ThreadId.make("one");
    yield* designs.create(input("one"));
    yield* designs.addStep({
      threadId,
      step: { _tag: "Round", round: 1, from: "brief", letters: [], words: "" },
    });
    const design = yield* designs.addStep({
      threadId,
      step: { _tag: "Pick", round: 1, letter: "B" },
    });
    expect(design.steps.map(({ _tag }) => _tag)).toEqual(["Round", "Pick"]);
    const error = yield* designs
      .addStep({ threadId: ThreadId.make("other"), step: { _tag: "HandOff" } })
      .pipe(Effect.flip);
    expect(error.reason).toBe("missing");
  }).pipe(Effect.provide(layer)),
);

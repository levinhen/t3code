import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { DesignDraftEvent } from "@t3tools/contracts/designs";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { followClaudeDesignDrafts } from "./claudeDesignDrafts.ts";
import * as DesignDrafts from "./DesignDrafts.ts";

const layer = DesignDrafts.layer.pipe(Layer.provideMerge(NodeServices.layer));
const threadId = ThreadId.make("design-thread");
const PAGE = "design/pricing/design.html";

type StreamEvent = Parameters<typeof followClaudeDesignDrafts>[1]["event"];

/** A folder with one page, and Claude's stream into it. */
const setUp = Effect.gen(function* () {
  const drafts = yield* DesignDrafts.DesignDrafts;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const cwd = yield* fileSystem.makeTempDirectoryScoped();
  yield* fileSystem.makeDirectory(path.join(cwd, "design/pricing"), { recursive: true });
  yield* fileSystem.writeFileString(path.join(cwd, PAGE), "<h1>Old</h1><p>Text</p>");
  const send = (event: object) =>
    followClaudeDesignDrafts(Option.some(drafts), {
      threadId,
      cwd,
      event: event as StreamEvent,
    });
  const start = (index: number, name: string) =>
    send({
      type: "content_block_start",
      index,
      content_block: { type: "tool_use", id: `call-${index}`, name, input: {} },
    });
  const json = (index: number, partial_json: string) =>
    send({
      type: "content_block_delta",
      index,
      delta: { type: "input_json_delta", partial_json },
    });
  const stop = (index: number) => send({ type: "content_block_stop", index });
  const call = (index: number, name: string, input: object) =>
    Effect.andThen(start(index, name), json(index, JSON.stringify(input)));
  const received: Array<DesignDraftEvent> = [];
  const listen = drafts.subscribe(threadId).pipe(
    Stream.runForEach((event) => Effect.sync(() => received.push(event))),
    Effect.forkScoped({ startImmediately: true }),
  );
  /** What reached the page since the last call. */
  const take = Effect.gen(function* () {
    yield* TestClock.adjust("1 second");
    return received.splice(0);
  });
  return {
    drafts,
    file: (name: string) => path.join(cwd, name),
    send,
    start,
    json,
    stop,
    call,
    listen,
    take,
  };
});

it.effect("sends a new page as it is written, to a page opened partway too", () =>
  Effect.gen(function* () {
    const { drafts, file, start, json, stop, listen, take } = yield* setUp;
    yield* listen;
    yield* start(1, "Write");
    yield* json(1, `{"file_path":${JSON.stringify(file("design/pricing/round-1.a.html"))},"conte`);
    yield* json(1, 'nt":"<h1>Pri');
    expect(yield* take).toEqual([
      { _tag: "Reset" },
      {
        _tag: "Start",
        id: "call-1",
        path: "design/pricing/round-1.a.html",
        edit: null,
        text: "<h1>Pri",
      },
    ]);
    yield* json(1, "cing \\ud83d");
    yield* json(1, "\\ude00</h1>");
    expect(yield* take).toEqual([{ _tag: "Text", id: "call-1", text: "cing 😀</h1>" }]);

    const late = yield* drafts.subscribe(threadId).pipe(Stream.take(2), Stream.runCollect);
    expect(late[1]).toMatchObject({ _tag: "Start", text: "<h1>Pricing 😀</h1>" });

    yield* json(1, '"}');
    yield* stop(1);
    expect(yield* take).toEqual([{ _tag: "End", id: "call-1", written: true }]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("places an edit in the page, and the next one on top of it before it is saved", () =>
  Effect.gen(function* () {
    const { file, stop, call, listen, take } = yield* setUp;
    yield* listen;
    const file_path = file(PAGE);
    yield* call(1, "Edit", { file_path, old_string: "Old", new_string: "New title" });
    yield* stop(1);
    yield* call(2, "Edit", { file_path, old_string: "New title</h1>", new_string: "Newer</h1>" });
    const edits = (yield* take).flatMap((event) =>
      event._tag === "Start" ? [[event.edit, event.text]] : [],
    );
    expect(edits).toEqual([
      [{ before: "<h1>", replaced: "New title</h1>", after: "<p>Text</p>" }, "Newer</h1>"],
    ]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("says when the agent stopped partway", () =>
  Effect.gen(function* () {
    const { drafts, file, call, listen, take } = yield* setUp;
    yield* listen;
    yield* call(1, "Edit", { file_path: file(PAGE), old_string: "Old", new_string: "New" });
    yield* take;
    yield* drafts.settle(threadId);
    expect(yield* take).toEqual([{ _tag: "End", id: "call-1", written: false }]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("follows a screen of a set, whose folder is in the set's", () =>
  Effect.gen(function* () {
    const { file, call, listen, take } = yield* setUp;
    yield* listen;
    const path = "design/shop/sign-in/design.html";
    yield* call(1, "Write", { file_path: file(path), content: "<h1>Sign in</h1>" });
    expect(yield* take).toMatchObject([
      { _tag: "Reset" },
      { _tag: "Start", path, text: "<h1>Sign in</h1>" },
    ]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("leaves out files that are not design pages, and edits that match nothing", () =>
  Effect.gen(function* () {
    const { file, call, listen, take } = yield* setUp;
    yield* listen;
    for (const [index, name] of [
      "src/index.html",
      "design/pricing/notes.md",
      "design/shop/sign-in/assets/logo.html",
      "../design/pricing/a.html",
    ].entries()) {
      yield* call(index, "Write", { file_path: file(name), content: "<p>Hi</p>" });
    }
    yield* call(5, "Edit", { file_path: file(PAGE), old_string: "Missing", new_string: "New" });
    yield* call(6, "Bash", { file_path: file(PAGE), content: "<p>Hi</p>" });
    expect(yield* take).toEqual([{ _tag: "Reset" }]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

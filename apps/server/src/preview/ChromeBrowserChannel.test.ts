import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  type ChromeHostCommand,
  type OrchestrationTaskGroupShell,
  type OrchestrationV2ThreadShell,
  TaskGroupId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { expect } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as TaskGroupStore from "../orchestration-v2/TaskGroupStore.ts";
import * as ChromeBrowserChannel from "./ChromeBrowserChannel.ts";
import * as DesktopBrowserChannel from "./DesktopBrowserChannel.ts";
import * as ForkBrowserChannel from "./ForkBrowserChannel.ts";
import * as PreviewManager from "./Manager.ts";

const groupId = TaskGroupId.make("group-checkout");
const group: OrchestrationTaskGroupShell = {
  id: groupId,
  title: "Checkout flow",
  hasCustomTitle: true,
  color: "slate",
  pinnedAt: null,
  pinOrderKey: null,
  archivedAt: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
};
let nextThreadId = 0;
const freshThreadId = () => ThreadId.make(`thread-chrome-${++nextThreadId}`);

const testServices = Layer.mergeAll(
  Layer.mock(ProjectionStore.ProjectionStoreV2)({
    getThreadShell: () => Effect.succeed({ taskGroupId: groupId } as OrchestrationV2ThreadShell),
  }),
  Layer.mock(TaskGroupStore.TaskGroupStore)({
    getShell: () => Effect.succeed(Option.some(group)),
  }),
  ServerConfig.layerTest(process.cwd(), { prefix: "t3-chrome-channel-" }),
  NodeCrypto.layer,
);

const layer = ChromeBrowserChannel.layer.pipe(
  Layer.provideMerge(PreviewManager.layer),
  Layer.provide(testServices),
  Layer.provide(NodeServices.layer),
);

/** A manager whose first list after an open misses the tab, as while `open` is still publishing it. */
const unsettledManager = Layer.effect(
  PreviewManager.PreviewManager,
  Effect.gen(function* () {
    const manager = yield* PreviewManager.PreviewManager;
    const unsettled = new Set<string>();
    return PreviewManager.PreviewManager.of({
      ...manager,
      open: (input) =>
        manager
          .open(input)
          .pipe(Effect.tap((snapshot) => Effect.sync(() => unsettled.add(snapshot.tabId)))),
      list: (input) =>
        manager.list(input).pipe(
          Effect.map((result) => {
            const sessions = result.sessions.filter((session) => !unsettled.has(session.tabId));
            unsettled.clear();
            return { ...result, sessions };
          }),
        ),
    });
  }),
).pipe(Layer.provide(PreviewManager.layer));

const forkLayer = ForkBrowserChannel.layer.pipe(
  Layer.provideMerge(ChromeBrowserChannel.layer),
  Layer.provideMerge(unsettledManager),
  Layer.provide(testServices),
  Layer.provide(NodeServices.layer),
);

/** A fake extension: the test reads what the server sends and answers as Chrome would. */
const connectExtension = Effect.gen(function* () {
  const channel = yield* ChromeBrowserChannel.ChromeBrowserChannel;
  const toServer = yield* Queue.unbounded<string>();
  const fromServer = yield* Queue.unbounded<ChromeHostCommand>();
  yield* channel
    .serve({
      messages: Stream.fromQueue(toServer),
      write: (message) => Queue.offer(fromServer, JSON.parse(message)).pipe(Effect.asVoid),
    })
    .pipe(Effect.forkScoped);
  return {
    channel,
    next: Queue.take(fromServer),
    answer: (event: object) => Queue.offer(toServer, JSON.stringify(event)),
  };
});

const openChromeTab = Effect.gen(function* () {
  const manager = yield* PreviewManager.PreviewManager;
  const snapshot = yield* manager.open({
    threadId: freshThreadId(),
    url: "https://example.com",
    profileId: "chrome",
  });
  return { threadId: snapshot.threadId, tabId: snapshot.tabId };
});

it.layer(layer)("ChromeBrowserChannel", (it) => {
  it.effect("opens a tab in its task group's window and attaches it", () =>
    Effect.gen(function* () {
      const { channel, next, answer } = yield* connectExtension;
      const key = yield* openChromeTab;

      const attached = yield* channel.awaitAttached(key, "5 seconds").pipe(Effect.forkChild);
      expect(yield* next).toEqual({
        type: "open",
        ...key,
        url: "https://example.com/",
        window: { key: `group:${groupId}`, name: "Checkout flow" },
      });
      yield* answer({ type: "attached", ...key });
      expect(yield* Fiber.join(attached)).toBe(true);
      expect(channel.isAttached(key)).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.effect("leaves a tab to the user once they cancel Chrome's debugging bar", () =>
    Effect.gen(function* () {
      const { channel, next, answer } = yield* connectExtension;
      const key = yield* openChromeTab;
      const first = yield* channel.awaitAttached(key, "5 seconds").pipe(Effect.forkChild);
      yield* next;
      yield* answer({ type: "attached", ...key });
      yield* Fiber.join(first);

      yield* answer({ type: "detached", ...key, reason: "canceled" });
      yield* answer({ type: "ping" });
      expect(yield* next).toEqual({ type: "pong" });
      expect(channel.isAttached(key)).toBe(false);
      expect(yield* channel.awaitAttached(key, "5 seconds")).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect("releases a thread's tabs when its turn ends and follows fixed sizes", () =>
    Effect.gen(function* () {
      const { channel, next, answer } = yield* connectExtension;
      const manager = yield* PreviewManager.PreviewManager;
      const key = yield* openChromeTab;
      const attached = yield* channel.awaitAttached(key, "5 seconds").pipe(Effect.forkChild);
      yield* next;
      yield* answer({ type: "attached", ...key });
      yield* Fiber.join(attached);

      yield* manager.resize({
        threadId: ThreadId.make(key.threadId),
        tabId: key.tabId,
        viewport: { _tag: "freeform", width: 390, height: 844 },
      });
      expect(yield* next).toEqual({
        type: "viewport",
        ...key,
        size: { width: 390, height: 844 },
      });

      yield* channel.turn(key.threadId, false);
      expect(yield* next).toEqual({ type: "release", ...key });
      expect(channel.isAttached(key)).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect("reports Chrome unreachable without an extension", () =>
    Effect.gen(function* () {
      const channel = yield* ChromeBrowserChannel.ChromeBrowserChannel;
      const key = yield* openChromeTab;
      expect(channel.connected()).toBe(false);
      expect(yield* channel.awaitAttached(key, "5 seconds")).toBe(false);
    }),
  );
});

it.layer(forkLayer)("ForkBrowserChannel", (it) => {
  it.effect("routes a Chrome tab the manager has not stored yet to Chrome", () =>
    Effect.gen(function* () {
      const { next, answer } = yield* connectExtension;
      const fork = yield* DesktopBrowserChannel.DesktopBrowserChannel;
      const key = yield* openChromeTab;

      const attached = yield* fork.awaitAttached(key, "5 seconds").pipe(Effect.forkChild);
      const first = yield* Effect.raceFirst(
        Fiber.join(attached).pipe(Effect.map((result) => ({ settled: result }))),
        next.pipe(Effect.map((command) => ({ command: command.type }))),
      );
      expect(first).toEqual({ command: "open" });
      yield* answer({ type: "attached", ...key });
      expect(yield* Fiber.join(attached)).toBe(true);
    }).pipe(Effect.scoped),
  );
});

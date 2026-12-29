import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { RunId, TaskGroupId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { BrowserProfileId } from "@t3tools/contracts/browserProfile";
import type { ChromeHostCommand } from "@t3tools/contracts/chromeHost";
import type { OrchestrationTaskGroupShell } from "@t3tools/contracts/orchestrationTaskGroup";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { PreviewTabId } from "@t3tools/contracts/preview";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";
import * as TestClock from "effect/testing/TestClock";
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

const active = new Set<ThreadId>();
const testServices = Layer.mergeAll(
  Layer.mock(ProjectionStore.ProjectionStoreV2)({
    getThreadShell: (id) =>
      Effect.succeed({
        taskGroupId: groupId,
        activeRunId: active.has(id) ? RunId.make("after-swap") : null,
      } as OrchestrationV2ThreadShell),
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

/** A tab an agent opened, as `preview_open` does; the user's own tabs have no owner. */
const openAgentTab = Effect.gen(function* () {
  const manager = yield* PreviewManager.PreviewManager;
  const snapshot = yield* manager.open({
    threadId: freshThreadId(),
    url: "https://example.com",
    profileId: "chrome",
    runtime: "server",
    automationOwner: "agent-session",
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

  it.effect("a late turn end cannot close a continued run or a newly opened tab", () =>
    Effect.gen(function* () {
      const { channel } = yield* connectExtension;
      const manager = yield* PreviewManager.PreviewManager;
      const key = yield* openAgentTab;
      const threadId = ThreadId.make(key.threadId);
      yield* channel.turn(threadId, false);
      active.add(threadId);
      yield* TestClock.adjust("20 seconds");
      expect((yield* manager.list({ threadId })).sessions).toHaveLength(1);
      active.delete(threadId);
      yield* channel.turn(threadId, false);
      const next = yield* manager.open({
        threadId,
        runtime: "server",
        profileId: "chrome",
        automationOwner: "new-owner",
      });
      yield* TestClock.adjust("20 seconds");
      expect((yield* manager.list({ threadId })).sessions.map((tab) => tab.tabId)).toEqual([
        next.tabId,
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("closes the tabs an agent opened shortly after its turn ends", () =>
    Effect.gen(function* () {
      const { channel, next, answer } = yield* connectExtension;
      const manager = yield* PreviewManager.PreviewManager;
      const key = yield* openAgentTab;
      const threadId = ThreadId.make(key.threadId);

      yield* channel.turn(key.threadId, false);
      yield* TestClock.adjust("5 seconds");
      expect((yield* manager.list({ threadId })).sessions).toHaveLength(1);
      yield* TestClock.adjust("20 seconds");
      expect(yield* next).toEqual({ type: "close", ...key });
      expect((yield* manager.list({ threadId })).sessions).toEqual([]);
      yield* answer({ type: "ping" });
      expect(yield* next).toEqual({ type: "pong" });
    }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps a tab when a new turn starts first, and a tab the user opened or took over",
    () =>
      Effect.gen(function* () {
        const { channel, next, answer } = yield* connectExtension;
        const manager = yield* PreviewManager.PreviewManager;
        const continued = yield* openAgentTab;
        const users = yield* openChromeTab;
        const canceled = yield* openAgentTab;
        const first = yield* channel.awaitAttached(canceled, "5 seconds").pipe(Effect.forkChild);
        yield* next;
        yield* answer({ type: "attached", ...canceled });
        yield* Fiber.join(first);
        yield* answer({ type: "detached", ...canceled, reason: "canceled" });
        yield* answer({ type: "ping" });
        expect(yield* next).toEqual({ type: "pong" });

        for (const key of [continued, users, canceled]) yield* channel.turn(key.threadId, false);
        yield* channel.turn(continued.threadId, true);
        yield* TestClock.adjust("30 seconds");
        yield* answer({ type: "ping" });
        expect(yield* next).toEqual({ type: "pong" });
        for (const key of [continued, users, canceled]) {
          const { sessions } = yield* manager.list({ threadId: ThreadId.make(key.threadId) });
          expect(sessions).toHaveLength(1);
        }
      }).pipe(Effect.scoped),
  );

  it.effect("hands a tab to the user's own window and drops it from T3", () =>
    Effect.gen(function* () {
      const { channel, next, answer } = yield* connectExtension;
      const manager = yield* PreviewManager.PreviewManager;
      const key = yield* openAgentTab;
      const attached = yield* channel.awaitAttached(key, "5 seconds").pipe(Effect.forkChild);
      yield* next;
      yield* answer({ type: "attached", ...key });
      yield* Fiber.join(attached);

      const kept = yield* channel.keep(key).pipe(Effect.forkChild);
      expect(yield* next).toEqual({ type: "handoff", ...key });
      yield* answer({ type: "closed", ...key });
      expect(yield* Fiber.join(kept)).toBe(true);
      expect((yield* manager.list({ threadId: ThreadId.make(key.threadId) })).sessions).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("closes tabs the extension reports that the server no longer knows", () =>
    Effect.gen(function* () {
      const { next, answer } = yield* connectExtension;
      const live = yield* openAgentTab;
      const forgotten = { threadId: freshThreadId(), tabId: "tab-from-before-the-restart" };

      yield* answer({ type: "tabs", tabs: [live, forgotten] });
      expect(yield* next).toEqual({ type: "close", ...forgotten });
      yield* answer({ type: "ping" });
      expect(yield* next).toEqual({ type: "pong" });
    }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps a Chrome tab restored from hot-swap handoff open when the extension reconnects",
    () =>
      Effect.gen(function* () {
        const manager = yield* PreviewManager.PreviewManager;
        const restoredKey = {
          threadId: freshThreadId(),
          tabId: PreviewTabId.make("tab-restored-chrome"),
        };
        yield* manager.restore({
          threadId: restoredKey.threadId,
          tabId: restoredKey.tabId,
          navStatus: { _tag: "Success", url: "https://example.test/app", title: "App" },
          canGoBack: false,
          canGoForward: false,
          profileId: BrowserProfileId.make("chrome:Default"),
          runtime: "server",
          automationOwner: "env\u0000session\u0000thread",
          updatedAt: "2026-12-21T00:00:00.000Z",
        });
        const { next, answer } = yield* connectExtension;
        const forgotten = { threadId: freshThreadId(), tabId: "tab-actually-stale" };

        yield* answer({ type: "tabs", tabs: [restoredKey, forgotten] });
        expect(yield* next).toEqual({ type: "close", ...forgotten });
        yield* answer({ type: "ping" });
        expect(yield* next).toEqual({ type: "pong" });
        const { sessions } = yield* manager.list({ threadId: restoredKey.threadId });
        expect(sessions.map((session) => session.tabId)).toEqual([restoredKey.tabId]);
      }).pipe(Effect.scoped),
  );

  it.effect("passes a tab's CDP frames on without a span for each", () =>
    Effect.gen(function* () {
      const spans: Array<string> = [];
      const tracer = Tracer.make({
        span: (options) => {
          spans.push(options.name);
          return new Tracer.NativeSpan(options);
        },
      });
      const { channel, next, answer } = yield* connectExtension.pipe(Effect.withTracer(tracer));
      const key = yield* openChromeTab;
      const attached = yield* channel.awaitAttached(key, "5 seconds").pipe(Effect.forkChild);
      yield* next;
      yield* answer({ type: "attached", ...key });
      yield* Fiber.join(attached);

      const url = yield* channel.endpoint(key);
      const frames = yield* Queue.unbounded<string>();
      yield* Effect.acquireRelease(
        Effect.callback<WebSocket>((resume) => {
          const socket = new WebSocket(url);
          socket.addEventListener("message", ({ data }) => Queue.offerUnsafe(frames, String(data)));
          socket.addEventListener("open", () => resume(Effect.succeed(socket)));
        }),
        (socket) => Effect.sync(() => socket.close()),
      );
      const sent = ["frame-1", "frame-2", "frame-3"];
      for (const message of sent) yield* answer({ type: "cdp", ...key, message });
      expect(yield* Effect.forEach(sent, () => Queue.take(frames))).toEqual(sent);
      yield* answer({ type: "ping" });
      expect(yield* next).toEqual({ type: "pong" });

      expect(spans.filter((name) => name === "ChromeBrowserChannel.handleEvent")).toHaveLength(1);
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

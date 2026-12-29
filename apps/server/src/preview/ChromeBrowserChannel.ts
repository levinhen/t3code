// @effect-diagnostics nodeBuiltinImport:off - Bridges Playwright's WebSocket transport to the extension's socket.
/** Tabs on the Chrome profile run in the user's own Chrome, reached through the T3 extension's socket. */
import * as NodeSocketServer from "@effect/platform-node/NodeSocketServer";
import { AuthPreviewOperateScope } from "@t3tools/contracts/auth";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { CHROME_HOST_ROUTE, ChromeHostEvent, type ChromeHostCommand, type ChromeHostDetachReason, type ChromeHostWindow, isChromeBrowserProfileId } from "@t3tools/contracts/chromeHost";
import type { PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as NodeCrypto from "node:crypto";

import { authenticateMediaRequest, failEnvironmentInternal } from "../auth/http.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as RestartLog from "../observability/RestartLog.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { TaskGroupStore } from "../orchestration-v2/TaskGroupStore.ts";
import * as PreviewManager from "./Manager.ts";
import * as ServerBrowserPage from "./ServerBrowserPage.ts";

/** Debugger bar policy: a tab lets go when its thread's turn ends or after this long unused. */
const IDLE_RELEASE_MS = 120_000;
/**
 * The tabs an agent opened close this long after its turn ends, unless a turn starts again
 * first: queued messages and follow-ups continue a task on the tab it was using.
 */
const CLOSE_AFTER_TURN_MS = 15_000;
const SWEEP_INTERVAL = "10 seconds";

const decodeEvent = Schema.decodeUnknownOption(Schema.fromJsonString(ChromeHostEvent));
const textDecoder = new TextDecoder();

export interface ChromeTabKey {
  readonly threadId: string;
  readonly tabId: string;
}

const keyOf = ({ threadId, tabId }: ChromeTabKey) => `${threadId}\u0000${tabId}`;
const keyFrom = (id: string): ChromeTabKey => {
  const [threadId = "", tabId = ""] = id.split("\u0000");
  return { threadId, tabId };
};

export const CHROME_TAB_UNAVAILABLE_MESSAGE =
  "This tab runs in the user's Chrome, which T3 cannot reach right now: the T3 Chrome extension is not connected, or the user stopped it with Cancel on Chrome's debugging bar. Do not retry. Tell the user, or open a new tab with preview_open (on another profile if Chrome stays unavailable).";

/** A Chrome-profile tab never falls back to the server's own Chromium. */
export const requireChromeAttached = (snapshot: PreviewSessionSnapshot, attached: boolean) => {
  if (attached || !isChromeBrowserProfileId(snapshot.profileId)) return;
  throw new ServerBrowserPage.ServerBrowserOperationError({
    tag: "PreviewAutomationExecutionError",
    message: CHROME_TAB_UNAVAILABLE_MESSAGE,
  });
};

export class ChromeBrowserChannel extends Context.Service<
  ChromeBrowserChannel,
  {
    readonly connected: () => boolean;
    /** Opens the tab in Chrome if needed; false when Chrome is unreachable or the user canceled. */
    readonly awaitAttached: (key: ChromeTabKey, timeout: Duration.Input) => Effect.Effect<boolean>;
    readonly isAttached: (key: ChromeTabKey) => boolean;
    readonly detached: Stream.Stream<ChromeTabKey>;
    readonly endpoint: (key: ChromeTabKey) => Effect.Effect<string, never, Scope.Scope>;
    readonly pointer: (
      key: ChromeTabKey,
      pointer: { readonly phase: "move" | "click"; readonly x: number; readonly y: number },
    ) => Effect.Effect<void>;
    readonly turn: (threadId: string, active: boolean) => Effect.Effect<void>;
    /**
     * Moves a tab into the user's own Chrome window and closes it here, so it outlives the agent's
     * turn. False when Chrome did not hand it over.
     */
    readonly keep: (key: ChromeTabKey) => Effect.Effect<boolean>;
    readonly serve: (socket: ChromeHostSocket) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/preview/ChromeBrowserChannel") {}

export interface ChromeHostSocket {
  readonly messages: Stream.Stream<string>;
  readonly write: (message: string) => Effect.Effect<void>;
}

interface Connection {
  readonly outgoing: Queue.Queue<string>;
}

const urlOf = (snapshot: PreviewSessionSnapshot) =>
  snapshot.navStatus._tag === "Idle" ? "about:blank" : snapshot.navStatus.url;

const make = Effect.gen(function* () {
  const manager = yield* PreviewManager.PreviewManager;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const taskGroups = yield* TaskGroupStore;
  const changes = yield* PubSub.unbounded<ChromeTabKey>();
  let connection: Connection | null = null;
  const attachedTabs = new Set<string>();
  // Cancel on the debugging bar hands those tabs to the user until a new tab is opened.
  const canceledTabs = new Set<string>();
  const lastUsed = new Map<string, number>();
  // Threads whose turn ended while they held agent tabs, and when those tabs close.
  type PendingClose = { readonly at: number; readonly tabIds: ReadonlySet<string> };
  const closeAt = new Map<string, PendingClose>();
  const handingOff = new Map<string, Deferred.Deferred<boolean>>();
  const inbound = new Map<string, Queue.Queue<string>>();
  const opening = new Map<string, Deferred.Deferred<boolean>>();
  // The fixed size each attached tab was last given; a new debugger session starts at the window's.
  const viewports = new Map<string, string>();

  const touch = (id: string) =>
    Effect.map(Clock.currentTimeMillis, (now) => void lastUsed.set(id, now));

  const send = (command: ChromeHostCommand) =>
    connection === null
      ? Effect.void
      : Queue.offer(connection.outgoing, JSON.stringify(command)).pipe(Effect.asVoid);

  const markDetached = Effect.fn("ChromeBrowserChannel.markDetached")(function* (
    id: string,
    reason: ChromeHostDetachReason,
  ) {
    const pending = opening.get(id);
    if (pending) {
      opening.delete(id);
      yield* Deferred.succeed(pending, false);
    }
    if (reason === "canceled") canceledTabs.add(id);
    viewports.delete(id);
    if (!attachedTabs.delete(id)) return;
    lastUsed.delete(id);
    const queue = inbound.get(id);
    if (queue) yield* Queue.shutdown(queue);
    yield* PubSub.publish(changes, keyFrom(id));
  });

  /** Asks the server browser to drop its connection; the endpoint's finalizer then releases the tab. */
  const release = Effect.fn("ChromeBrowserChannel.release")(function* (id: string) {
    if (!attachedTabs.has(id)) return;
    if (!inbound.has(id)) {
      attachedTabs.delete(id);
      lastUsed.delete(id);
      yield* send({ type: "release", ...keyFrom(id) });
      return;
    }
    yield* PubSub.publish(changes, keyFrom(id));
  });

  /** Tabs an agent opened and still drives; one the user took over with Cancel stays theirs. */
  const agentTabs = (threadId: string) =>
    manager
      .list({ threadId: ThreadId.make(threadId) })
      .pipe(
        Effect.map(({ sessions }) =>
          sessions.filter(
            (session) =>
              isChromeBrowserProfileId(session.profileId) &&
              session.automationOwner !== undefined &&
              !canceledTabs.has(keyOf(session)),
          ),
        ),
      );

  const closeAgentTabs = Effect.fn("ChromeBrowserChannel.closeAgentTabs")(function* (
    threadId: string,
    pending: PendingClose,
  ) {
    // A held turn can be back in the projection before the activity subscription catches up.
    // A failed read leaves the batch pending for the next sweep.
    const id = ThreadId.make(threadId);
    const tabs = yield* agentTabs(threadId);
    const shell = yield* projections.getThreadShell(id);
    if (closeAt.get(threadId) !== pending) return;
    if (shell?.activeRunId != null) {
      for (const tabId of pending.tabIds)
        yield* RestartLog.record({
          event: "preview",
          threadId,
          tabId,
          runId: shell.activeRunId,
          outcome: "kept",
          reason: "active-run",
        });
    } else {
      for (const tab of tabs) {
        if (closeAt.get(threadId) !== pending) return;
        if (!pending.tabIds.has(tab.tabId) || canceledTabs.has(keyOf(tab))) continue;
        yield* manager.close({ threadId: id, tabId: tab.tabId }).pipe(
          Effect.andThen(
            RestartLog.record({
              event: "preview",
              threadId,
              tabId: tab.tabId,
              outcome: "closed",
              reason: "turn-ended",
            }),
          ),
          Effect.ignore,
        );
      }
    }
    if (closeAt.get(threadId) === pending) closeAt.delete(threadId);
  });

  const windowFor = (threadId: string) =>
    projections.getThreadShell(ThreadId.make(threadId)).pipe(
      Effect.flatMap((shell): Effect.Effect<ChromeHostWindow, unknown> => {
        if (!shell) return Effect.succeed({ key: `thread:${threadId}`, name: "T3" });
        const groupId = shell.taskGroupId;
        if (groupId) {
          return taskGroups.getShell(groupId).pipe(
            Effect.map((group) => ({
              key: `group:${groupId}`,
              name: Option.match(group, { onNone: () => shell.title, onSome: (g) => g.title }),
            })),
          );
        }
        const model = shell.modelSelection.model;
        return Effect.succeed({
          key: `project:${shell.projectId}:${shell.modelSelection.instanceId}:${model}`,
          name: model,
        });
      }),
      Effect.orElseSucceed(() => ({ key: `thread:${threadId}`, name: "T3" })),
    );

  const syncViewport = Effect.fn("ChromeBrowserChannel.syncViewport")(function* (
    snapshot: PreviewSessionSnapshot,
  ) {
    const id = keyOf(snapshot);
    if (!attachedTabs.has(id)) return;
    const viewport = snapshot.viewport;
    const size =
      viewport === undefined || viewport._tag === "fill"
        ? null
        : { width: viewport.width, height: viewport.height };
    const sent = size === null ? "window" : `${size.width}x${size.height}`;
    if ((viewports.get(id) ?? "window") === sent) return;
    viewports.set(id, sent);
    yield* send({ type: "viewport", threadId: snapshot.threadId, tabId: snapshot.tabId, size });
  });

  const awaitAttached = Effect.fn("ChromeBrowserChannel.awaitAttached")(function* (
    key: ChromeTabKey,
    timeout: Duration.Input,
  ) {
    const id = keyOf(key);
    if (attachedTabs.has(id)) return true;
    if (connection === null || canceledTabs.has(id)) return false;
    let pending = opening.get(id);
    if (!pending) {
      const { sessions } = yield* manager.list({ threadId: ThreadId.make(key.threadId) });
      const snapshot = sessions.find((session) => session.tabId === key.tabId);
      if (!snapshot) return false;
      const window = yield* windowFor(key.threadId);
      pending = yield* Deferred.make<boolean>();
      opening.set(id, pending);
      yield* send({ type: "open", ...key, url: urlOf(snapshot), window });
    }
    const attached = yield* Deferred.await(pending).pipe(Effect.timeoutOption(timeout));
    if (opening.get(id) === pending) opening.delete(id);
    return Option.getOrElse(attached, () => false);
  });

  const endpoint = Effect.fn("ChromeBrowserChannel.endpoint")(function* (key: ChromeTabKey) {
    const id = keyOf(key);
    const secret = NodeCrypto.randomBytes(24).toString("base64url");
    const server = yield* NodeSocketServer.makeWebSocket({
      host: "127.0.0.1",
      port: 0,
      path: `/${secret}`,
    }).pipe(Effect.orDie);
    const queue = yield* Queue.unbounded<string>();
    inbound.set(id, queue);
    if (!attachedTabs.has(id)) {
      inbound.delete(id);
      return yield* Effect.die("The Chrome tab detached before the server connected.");
    }
    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        if (inbound.get(id) === queue) inbound.delete(id);
        yield* Queue.shutdown(queue);
        if (attachedTabs.delete(id)) {
          lastUsed.delete(id);
          yield* send({ type: "release", ...key });
        }
      }),
    );
    let connected = false;
    yield* server
      .run((socket) =>
        Effect.gen(function* () {
          if (connected) return;
          connected = true;
          const writer = yield* socket.writer;
          const reader = yield* socket.reader;
          const toPlaywright = Stream.fromQueue(queue).pipe(
            Stream.runForEach((message) => writer.write(message)),
            Effect.exit,
          );
          const toChrome = reader.pull.pipe(
            Effect.flatMap((frames) =>
              Effect.forEach(
                frames,
                (frame) =>
                  touch(id).pipe(
                    Effect.andThen(
                      send({
                        type: "cdp",
                        ...key,
                        message: typeof frame === "string" ? frame : textDecoder.decode(frame),
                      }),
                    ),
                  ),
                { discard: true },
              ),
            ),
            Effect.forever,
          );
          return yield* Effect.raceFirst(toPlaywright, toChrome);
        }).pipe(Effect.scoped, Effect.ignore),
      )
      .pipe(Effect.forkScoped);
    const address = server.address;
    if (address._tag !== "InetAddressV4") return yield* Effect.die("Unexpected relay address.");
    return `ws://127.0.0.1:${address.port}/${secret}`;
  });

  const handleEvent = Effect.fn("ChromeBrowserChannel.handleEvent")(function* (
    event: Exclude<ChromeHostEvent, { type: "cdp" | "ping" }>,
  ) {
    if (event.type === "tabs") {
      // A server that restarted lost its tabs while the extension kept their pages open.
      return yield* Effect.forEach(
        event.tabs,
        (tab) =>
          manager
            .list({ threadId: ThreadId.make(tab.threadId) })
            .pipe(
              Effect.flatMap(({ sessions }) =>
                sessions.some((session) => session.tabId === tab.tabId)
                  ? Effect.void
                  : send({ type: "close", ...tab }),
              ),
            ),
        { discard: true },
      );
    }
    const id = keyOf(event);
    switch (event.type) {
      case "attached": {
        attachedTabs.add(id);
        yield* touch(id);
        const { sessions } = yield* manager.list({ threadId: ThreadId.make(event.threadId) });
        const snapshot = sessions.find((session) => session.tabId === event.tabId);
        if (snapshot) yield* syncViewport(snapshot);
        const pending = opening.get(id);
        opening.delete(id);
        if (pending) yield* Deferred.succeed(pending, true);
        return;
      }
      case "openFailed": {
        yield* Effect.logWarning("Chrome could not open a preview tab", { message: event.message });
        const pending = opening.get(id);
        opening.delete(id);
        if (pending) yield* Deferred.succeed(pending, false);
        return;
      }
      case "detached":
        return yield* markDetached(id, event.reason);
      case "closed": {
        yield* markDetached(id, "closed");
        yield* manager
          .close({ threadId: ThreadId.make(event.threadId), tabId: event.tabId })
          .pipe(Effect.ignore);
        const handedOff = handingOff.get(id);
        handingOff.delete(id);
        if (handedOff) yield* Deferred.succeed(handedOff, true);
        return;
      }
    }
  });

  // Untraced: a page in use sends thousands of CDP frames an hour, each of which would be a span.
  const receive = Effect.fnUntraced(function* (current: Connection, event: ChromeHostEvent) {
    if (connection !== current) return;
    if (event.type === "ping") return yield* send({ type: "pong" });
    if (event.type !== "cdp") return yield* handleEvent(event);
    const queue = inbound.get(keyOf(event));
    if (queue) yield* Queue.offer(queue, event.message);
  });

  const detachAll = Effect.fn("ChromeBrowserChannel.detachAll")(function* () {
    for (const id of [...attachedTabs, ...opening.keys()]) yield* markDetached(id, "other");
  });

  const serve = Effect.fn("ChromeBrowserChannel.serve")(function* (socket: ChromeHostSocket) {
    const outgoing = yield* Queue.unbounded<string>();
    const previous = connection;
    const current: Connection = { outgoing };
    connection = current;
    // One Chrome at a time: a newer connection replaces the older one and its tabs.
    if (previous) yield* Queue.shutdown(previous.outgoing);
    yield* detachAll();
    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        yield* Queue.shutdown(outgoing);
        if (connection !== current) return;
        connection = null;
        yield* detachAll();
      }),
    );
    const toChrome = Stream.fromQueue(outgoing).pipe(Stream.runForEach(socket.write));
    const fromChrome = socket.messages.pipe(
      Stream.runForEach((message) =>
        Option.match(decodeEvent(message), {
          onNone: () => Effect.void,
          onSome: (event) => receive(current, event),
        }),
      ),
    );
    yield* Effect.raceFirst(toChrome, fromChrome);
  });

  yield* manager.registerBeforeClose((snapshots) =>
    Effect.forEach(
      snapshots,
      (snapshot) => {
        const id = keyOf(snapshot);
        canceledTabs.delete(id);
        const known = attachedTabs.has(id) || inbound.has(id);
        attachedTabs.delete(id);
        lastUsed.delete(id);
        viewports.delete(id);
        return known || isChromeBrowserProfileId(snapshot.profileId)
          ? send({ type: "close", threadId: snapshot.threadId, tabId: snapshot.tabId })
          : Effect.void;
      },
      { discard: true },
    ),
  );

  yield* manager.events.pipe(
    Stream.runForEach((event) =>
      event.type === "resized" && isChromeBrowserProfileId(event.snapshot.profileId)
        ? syncViewport(event.snapshot)
        : Effect.void,
    ),
    Effect.forkScoped,
  );

  yield* Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const idle = [...attachedTabs].filter((id) => (lastUsed.get(id) ?? 0) < now - IDLE_RELEASE_MS);
    yield* Effect.forEach(idle, release, { discard: true });
    for (const [threadId, pending] of closeAt) {
      if (pending.at <= now) yield* closeAgentTabs(threadId, pending).pipe(Effect.ignore);
    }
  }).pipe(Effect.repeat(Schedule.spaced(SWEEP_INTERVAL)), Effect.forkScoped);

  return ChromeBrowserChannel.of({
    connected: () => connection !== null,
    awaitAttached,
    isAttached: (key) => attachedTabs.has(keyOf(key)),
    detached: Stream.fromPubSub(changes),
    endpoint,
    pointer: Effect.fn("ChromeBrowserChannel.pointer")(function (key, pointer) {
      const id = keyOf(key);
      if (!attachedTabs.has(id)) return Effect.void;
      return Effect.andThen(touch(id), send({ type: "pointer", ...key, ...pointer }));
    }),
    turn: Effect.fn("ChromeBrowserChannel.turn")(function* (threadId, active) {
      if (active) {
        closeAt.delete(threadId);
        return;
      }
      const ids = [...attachedTabs].filter((id) => keyFrom(id).threadId === threadId);
      yield* Effect.forEach(ids, release, { discard: true });
      const tabs = yield* agentTabs(threadId);
      if (!tabs.length) return;
      closeAt.set(threadId, {
        at: (yield* Clock.currentTimeMillis) + CLOSE_AFTER_TURN_MS,
        tabIds: new Set(tabs.map((tab) => tab.tabId)),
      });
    }),
    keep: Effect.fn("ChromeBrowserChannel.keep")(function* (key) {
      const id = keyOf(key);
      if (connection === null) return false;
      // A tab Chrome never opened has nothing to hand over yet.
      if (!canceledTabs.has(id) && !(yield* awaitAttached(key, "10 seconds"))) return false;
      const handedOff = yield* Deferred.make<boolean>();
      handingOff.set(id, handedOff);
      yield* send({ type: "handoff", ...key });
      const result = yield* Deferred.await(handedOff).pipe(Effect.timeoutOption("10 seconds"));
      handingOff.delete(id);
      return Option.getOrElse(result, () => false);
    }),
    serve,
  });
});

export const layer = Layer.effect(ChromeBrowserChannel, make);

/** The route and the browser channel share this one instance. */
export const layerLive = layer.pipe(Layer.provide(ProjectionStore.layer));

const handler = Effect.fnUntraced(function* (channel: ChromeBrowserChannel["Service"]) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.headers.upgrade?.toLowerCase() !== "websocket") {
    return HttpServerResponse.text("Not Found", { status: 404 });
  }
  const session = yield* authenticateMediaRequest(AuthPreviewOperateScope);
  const sessions = yield* SessionStore.SessionStore;
  const socket = yield* request.upgrade;
  const reader = yield* socket.reader;
  const writer = yield* socket.writer;
  const messages = Stream.fromEffectRepeat(reader.pull).pipe(
    Stream.flatMap((chunks) => Stream.fromIterable(chunks)),
    Stream.map((chunk) => (typeof chunk === "string" ? chunk : textDecoder.decode(chunk))),
    Stream.catch(() => Stream.empty),
  );
  const served = channel
    .serve({
      messages,
      write: (message) => writer.write(message).pipe(Effect.ignore),
    })
    .pipe(Effect.scoped);
  yield* Effect.raceFirst(
    served,
    sessions.awaitInvalidation(session.sessionId).pipe(
      Effect.catchTags({
        SessionCredentialVerificationError: (error) =>
          failEnvironmentInternal("internal_error", error).pipe(Effect.ignore),
      }),
    ),
  );
  return HttpServerResponse.empty();
});

export const routeLayer = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const channel = yield* ChromeBrowserChannel;
    yield* router.add("GET", CHROME_HOST_ROUTE, handler(channel));
  }),
).pipe(Layer.provide(layerLive));

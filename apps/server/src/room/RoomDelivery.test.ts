import { describe, expect, it } from "@effect/vitest";
import {
  ProviderInstanceId,
  ROOM_MESSAGE_MAX_CHARS,
  ROOM_NOTICE_MAX_BYTES,
  ROOM_PAGE_MESSAGES,
  ROOM_WIRE_TEXT_MAX_BYTES,
  RoomMessageId,
  type RoomPostInput,
  RunId,
  TaskGroupId,
  ThreadId,
} from "@t3tools/contracts";
import { routineSpan } from "@t3tools/shared/observability";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as RoomDeliveryWorker from "./RoomDeliveryWorker.ts";
import * as RoomService from "./RoomService.ts";
import * as RoomStore from "./RoomStore.ts";
import { makeFakeRoomThreads } from "./RoomThreads.testkit.ts";

type Fake = ReturnType<typeof makeFakeRoomThreads>;

const room = TaskGroupId.make("room");
const fullAccess = { runtimeMode: "full-access", interactionMode: "default" } as const;
let messageCounter = 0;
const nextId = () => RoomMessageId.make(`m-${++messageCounter}`);

const layerFor = (fake: Fake) =>
  RoomDeliveryWorker.layer.pipe(
    Layer.provideMerge(RoomService.layer),
    Layer.provideMerge(RoomStore.layer),
    Layer.provideMerge(fake.layer),
    Layer.provide(ServerSettings.ServerSettingsService.layerTest({ roomsEnabled: true })),
    Layer.provide(SqlitePersistence.layerMemory),
  );

const services = Effect.gen(function* () {
  return {
    rooms: yield* RoomService.RoomService,
    worker: yield* RoomDeliveryWorker.RoomDeliveryWorker,
    store: yield* RoomStore.RoomStore,
  };
});

it.effect(
  "uses the same delivery queue for a private family without leaking to the task group",
  () => {
    const fake = makeFakeRoomThreads();
    fake.addGroup(room, "Task group");
    const main = fake.addThread("main", { taskGroupId: room });
    const peer = fake.addThread("unrelated-peer", { taskGroupId: room, model: "claude-haiku" });
    const child = fake.addThread("child", { model: "claude-opus" });
    fake.setShell(child, {
      lineage: { rootThreadId: main, relationshipToParent: "subagent", parentThreadId: main },
    });
    return Effect.gen(function* () {
      const { rooms, worker } = yield* services;
      yield* rooms.open({ roomId: room });
      expect(yield* rooms.checkMember!(main)).toBe(true);
      expect(yield* rooms.checkFamilyMember!(main)).toBe(true);
      expect(yield* rooms.checkFamilyMember!(child)).toBe(true);
      expect(yield* rooms.checkFamilyMember!(peer)).toBe(false);
      const family = yield* rooms.readAsMember({ threadId: child, scope: "family" });
      expect(family.members).toContain(
        '@main (task "main", gpt-6.2, shares your checkout, writer)',
      );
      expect(family.members).toHaveLength(2);
      const request = yield* rooms.postAsMember({
        threadId: child,
        scope: "family",
        messageId: nextId(),
        text: "@main Please decide between the two implementations.",
        kind: "request",
        replyTo: null,
        sourceRunId: null,
        senderLimits: fullAccess,
      });
      expect(request.woken.map((wake) => wake.handle)).toEqual(["main"]);
      yield* worker.sweep;
      expect(fake.deliveries(main)).toHaveLength(1);
      expect(fake.deliveries(main)[0]?.text).toContain('scope:"family"');
      expect(fake.deliveries(peer)).toHaveLength(0);
      const group = yield* rooms.readAsMember({ threadId: main, scope: "room" });
      expect(group.messages.some((message) => message.text.includes("two implementations"))).toBe(
        false,
      );
      const received = yield* rooms.readAsMember({
        threadId: main,
        scope: "family",
        seq: request.message.seq,
      });
      expect(received.messages[0]?.text).toContain("two implementations");
      expect(received.you).toBe("@main");
      const reply = yield* rooms.postAsMember({
        threadId: main,
        scope: "family",
        messageId: nextId(),
        text: "Use the first implementation.",
        kind: "notify",
        replyTo: request.message.seq,
        sourceRunId: null,
        senderLimits: fullAccess,
      });
      expect(reply.woken.map((wake) => `@${wake.handle}`)).toEqual([family.you]);
      yield* worker.sweep;
      expect(fake.deliveries(child)).toHaveLength(1);
      expect(fake.deliveries(child)[0]?.text).toContain("Use the first implementation.");
    }).pipe(Effect.provide(layerFor(fake)));
  },
);

/** A text that asks these members: their handles lead it. */
const asking = (mentions: ReadonlyArray<string>, text: string) =>
  [...mentions.map((handle) => `@${handle}`), text].join(" ");

const userAsks = (mentions: ReadonlyArray<string>, text = "Please look at session.ts.") =>
  Effect.flatMap(RoomService.RoomService, (rooms) =>
    rooms.post({ roomId: room, messageId: nextId(), text: asking(mentions, text) }),
  );

const memberPosts = (
  threadId: ThreadId,
  fields: {
    readonly kind: "notify" | "request";
    readonly mentions?: ReadonlyArray<string>;
    readonly replyTo?: number;
    readonly text?: string;
    readonly limits?: RoomStore.ModeLimits;
  },
) =>
  Effect.flatMap(RoomService.RoomService, (rooms) =>
    rooms.postAsMember({
      threadId,
      messageId: nextId(),
      text: asking(fields.mentions ?? [], fields.text ?? `${threadId} says hi`),
      kind: fields.kind,
      replyTo: fields.replyTo ?? null,
      sourceRunId: null,
      senderLimits: fields.limits ?? fullAccess,
    }),
  );

/** Two sweeps: the first delivers, the second sees which deliveries started or ended. */
const settle = Effect.flatMap(RoomDeliveryWorker.RoomDeliveryWorker, (worker) =>
  worker.sweep.pipe(Effect.andThen(worker.sweep)),
);

const deliveryStatuses = (threadId: ThreadId) =>
  Effect.flatMap(RoomStore.RoomStore, (store) =>
    store.listDeliveries({ threadId }).pipe(Effect.map((list) => list.map((d) => d.status))),
  );

describe("room deliveries", () => {
  it.effect("a sweep with nothing to deliver makes only spans the trace file samples", () => {
    const fake = makeFakeRoomThreads();
    fake.addGroup(room, "Room");
    fake.addThread("thread-claude", { taskGroupId: room, model: "claude-opus-5-5" });
    return Effect.gen(function* () {
      const { rooms, worker } = yield* services;
      yield* rooms.open({ roomId: room });
      const spans: Array<Tracer.NativeSpan> = [];
      const tracer = Tracer.make({
        span: (options) => {
          const span = new Tracer.NativeSpan(options);
          spans.push(span);
          return span;
        },
      });
      yield* worker.sweep.pipe(Effect.withTracer(tracer));

      const own = spans.filter((span) => span.name.startsWith("Room"));
      expect(own.length).toBeGreaterThan(0);
      for (const span of own) {
        expect(Object.fromEntries(span.attributes), span.name).toMatchObject(routineSpan);
      }
    }).pipe(Effect.provide(layerFor(fake)));
  });

  it.effect("a request reaches its member, the reply wakes the asker, and a notify ends it", () => {
    const fake = makeFakeRoomThreads();
    fake.addGroup(room, "Auth refactor");
    const claude = fake.addThread("thread-claude", { taskGroupId: room, model: "claude-opus-5-5" });
    const codex = fake.addThread("thread-codex", { taskGroupId: room, worktreePath: "/w/codex" });
    return Effect.gen(function* () {
      const { rooms } = yield* services;
      yield* rooms.open({ roomId: room });
      const ask = yield* userAsks(["claude"], "Split session.ts, then get it reviewed.");
      yield* settle;
      expect(fake.deliveries(claude)).toHaveLength(1);
      expect(fake.deliveries(codex)).toHaveLength(0);

      const request = yield* memberPosts(claude, {
        kind: "request",
        mentions: ["codex"],
        replyTo: ask.message.seq,
        text: "Split into 3 files on feat/session. Review expiry.ts?",
      });
      expect(request.woken).toEqual([{ handle: "codex", outcome: "queued" }]);
      yield* settle;
      const toCodex = fake.deliveries(codex)[0]!.text;
      expect(toCodex).toContain(`Woken by @claude's request #${request.message.seq}.`);
      expect(toCodex).toContain(
        `Answer #${request.message.seq} with room_post(replyTo:${request.message.seq}).`,
      );
      expect(toCodex).toContain("Room rules:");

      // claude is still working, so codex's reply waits for it to finish.
      const reply = yield* memberPosts(codex, {
        kind: "notify",
        replyTo: request.message.seq,
        text: "Clock skew is handled. LGTM.",
      });
      yield* settle;
      expect(fake.deliveries(claude)).toHaveLength(1);
      fake.finish(claude);
      fake.finish(codex);
      yield* settle;
      const toClaude = fake.deliveries(claude)[1]!.text;
      expect(toClaude).toContain(
        `#${reply.message.seq} answers your request #${request.message.seq}.`,
      );
      expect(toClaude).not.toContain("Room rules:");

      fake.finish(claude);
      const done = yield* memberPosts(claude, { kind: "notify", text: "Merged." });
      expect(done.woken).toEqual([]);
      yield* settle;
      expect(fake.deliveries(claude)).toHaveLength(2);
      expect(fake.deliveries(codex)).toHaveLength(1);
      expect(yield* deliveryStatuses(claude)).toEqual(["finished", "finished"]);
    }).pipe(Effect.provide(layerFor(fake)));
  });

  it.effect(
    "posts land once and every delivery is taken once across failed and repeated sends",
    () => {
      const fake = makeFakeRoomThreads();
      fake.addGroup(room, "Room");
      const claude = fake.addThread("thread-claude", {
        taskGroupId: room,
        model: "claude-opus-5-5",
      });
      const codex = fake.addThread("thread-codex", { taskGroupId: room, worktreePath: "/w/codex" });
      return Effect.gen(function* () {
        const { rooms, worker, store } = yield* services;
        yield* rooms.open({ roomId: room });
        yield* userAsks(["claude", "codex"]);
        fake.failNextSend();
        yield* worker.sweep;
        // One send failed and stayed claimed; the next sweep sends it again.
        expect(fake.acceptedCount()).toBe(1);
        yield* settle;
        expect(fake.acceptedCount()).toBe(2);

        // Both members and the user post at once.
        const [a, b, user] = yield* Effect.all(
          [
            memberPosts(claude, { kind: "request", mentions: ["codex"] }),
            memberPosts(codex, { kind: "request", mentions: ["claude"] }),
            userAsks(["codex"], "#42 from the user"),
          ],
          { concurrency: "unbounded" },
        );
        expect(new Set([a.message.seq, b.message.seq, user.message.seq]).size).toBe(3);

        fake.finish(claude);
        fake.finish(codex);
        yield* worker.sweep;
        // A crash after the send but before it was marked sent: the next sweep resends it.
        for (const delivery of yield* store.listDeliveries({ statuses: ["sent"] })) {
          yield* store.setDeliveryStatus({
            deliveryId: delivery.id,
            from: ["sent"],
            to: "claimed",
            now: "2026-11-30T00:00:00.000Z",
          });
        }
        yield* settle;
        expect(fake.deliveries(claude)).toHaveLength(2);
        expect(fake.deliveries(codex)).toHaveLength(2);
        expect(fake.acceptedCount()).toBe(4);
        expect(fake.deliveries(codex)[1]!.text).toContain("#42 from the user");
      }).pipe(Effect.provide(layerFor(fake)));
    },
  );

  it.effect("a member in a private turn gets room messages only after it ends", () => {
    const fake = makeFakeRoomThreads();
    fake.addGroup(room, "Room");
    const codex = fake.addThread("thread-codex", { taskGroupId: room });
    return Effect.gen(function* () {
      const { rooms } = yield* services;
      yield* rooms.open({ roomId: room });
      const privateRun = fake.userTurn(codex, "fix the tests");
      yield* userAsks(["codex"]);
      yield* settle;
      expect(fake.deliveries(codex)).toHaveLength(0);
      expect(fake.run(codex, privateRun.id)?.status).toBe("running");

      fake.finish(codex);
      yield* settle;
      expect(fake.deliveries(codex)).toHaveLength(1);
      expect(fake.activeRun(codex)?.userMessageId).toBe(fake.deliveries(codex)[0]!.id);
    }).pipe(Effect.provide(layerFor(fake)));
  });

  it.effect(
    "what a member writes from its own thread leaves the room read; a room turn's does not",
    () => {
      const fake = makeFakeRoomThreads();
      fake.addGroup(room, "Room");
      const codex = fake.addThread("thread-codex", { taskGroupId: room });
      return Effect.gen(function* () {
        const { rooms, store } = yield* services;
        yield* rooms.open({ roomId: room });
        const postFrom = (runId: RunId, text: string) =>
          rooms.postAsMember({
            threadId: codex,
            messageId: nextId(),
            text,
            kind: "notify",
            replyTo: null,
            sourceRunId: runId,
            senderLimits: fullAccess,
          });
        const readAll = Effect.flatMap(store.getState(room), (state) =>
          store.markRead({ roomId: room, throughSeq: state!.lastSeq }),
        );

        const privateRun = fake.userTurn(codex, "fix the tests");
        yield* postFrom(privateRun.id, "FYI: the tests live on feat/tests now.");
        yield* rooms.setNoticeAsMember({
          threadId: codex,
          text: "@codex owns the tests.",
          expectedRevision: 0,
        });
        expect(yield* store.isUnread(room)).toBe(false);

        fake.finish(codex);
        yield* userAsks(["codex"]);
        yield* settle;
        const roomRun = fake.activeRun(codex)!;
        expect(roomRun.userMessageId).toBe(fake.deliveries(codex)[0]!.id);
        yield* postFrom(roomRun.id, "Done.");
        expect(yield* store.isUnread(room)).toBe(true);
        yield* readAll;
        yield* rooms.setNoticeAsMember({
          threadId: codex,
          text: "@codex finished the tests.",
          expectedRevision: 1,
        });
        expect(yield* store.isUnread(room)).toBe(true);
      }).pipe(Effect.provide(layerFor(fake)));
    },
  );

  it.effect(
    "a room run continued after a restart still belongs to the room, so stop reaches it",
    () => {
      const fake = makeFakeRoomThreads();
      fake.addGroup(room, "Room");
      const codex = fake.addThread("thread-codex", { taskGroupId: room });
      return Effect.gen(function* () {
        const { rooms, store } = yield* services;
        yield* rooms.open({ roomId: room });
        yield* userAsks(["codex"]);
        yield* settle;
        const continued = fake.restartContinuation(codex);
        yield* settle;
        expect(yield* deliveryStatuses(codex)).toEqual(["consumed"]);
        const state = (yield* store.getState(room))!;
        yield* rooms.control({
          roomId: room,
          operationId: "stop",
          expectedVersion: state.version,
          action: { type: "stop" },
        });
        expect(fake.run(codex, continued.id)?.status).toBe("interrupted");
      }).pipe(Effect.provide(layerFor(fake)));
    },
  );

  it.effect(
    "a lower-permission sender's wake waits for the user; others in the batch go on",
    () => {
      const fake = makeFakeRoomThreads();
      fake.addGroup(room, "Room");
      const reviewer = fake.addThread("thread-reviewer", {
        taskGroupId: room,
        model: "claude-opus-5-5",
        runtimeMode: "approval-required",
        interactionMode: "plan",
      });
      const codex = fake.addThread("thread-codex", { taskGroupId: room });
      return Effect.gen(function* () {
        const { rooms } = yield* services;
        yield* rooms.open({ roomId: room });
        fake.userTurn(codex, "busy");
        const low = yield* memberPosts(reviewer, {
          kind: "request",
          mentions: ["codex"],
          limits: { runtimeMode: "approval-required", interactionMode: "plan" },
          text: "Please change the expiry window.",
        });
        expect(low.woken).toEqual([{ handle: "codex", outcome: "needs-user" }]);
        const user = yield* userAsks(["codex"], "And rerun the tests.");
        fake.finish(codex);
        yield* settle;
        const first = fake.deliveries(codex)[0]!.text;
        expect(first).toContain(`Woken by the user's message #${user.message.seq}.`);
        expect(first).not.toContain(`Answer #${low.message.seq}`);
        const snapshot = yield* rooms.history({ roomId: room, beforeSeq: 100 });
        expect(snapshot.messages.at(-1)?.systemKind).toBe("wake-blocked");
        expect(snapshot.wakes.find((wake) => wake.seq === low.message.seq)?.status).toBe("blocked");

        fake.finish(codex);
        yield* settle;
        yield* rooms.updateMember({
          roomId: room,
          threadId: codex,
          action: { type: "wake-blocked", seq: low.message.seq },
        });
        yield* settle;
        expect(fake.deliveries(codex)[1]!.text).toContain(`Answer #${low.message.seq}`);
      }).pipe(Effect.provide(layerFor(fake)));
    },
  );

  it.effect("a settled member wakes only when the user asks it or wakes it as the user", () => {
    const fake = makeFakeRoomThreads();
    fake.addGroup(room, "Room");
    const claude = fake.addThread("thread-claude", { taskGroupId: room, model: "claude-opus-5-5" });
    const codex = fake.addThread("thread-codex", { taskGroupId: room });
    return Effect.gen(function* () {
      const { rooms } = yield* services;
      yield* rooms.open({ roomId: room });
      fake.setShell(codex, { settledOverride: "settled" });

      yield* userAsks([], "Where are we?");
      yield* settle;
      expect(fake.deliveries(claude)).toHaveLength(1);
      expect(fake.deliveries(codex)).toHaveLength(0);

      const request = yield* memberPosts(claude, {
        kind: "request",
        mentions: ["codex"],
        text: "Review expiry.ts?",
      });
      expect(request.woken).toEqual([{ handle: "codex", outcome: "settled" }]);
      yield* settle;
      expect(fake.deliveries(codex)).toHaveLength(0);
      const snapshot = yield* rooms.history({ roomId: room, beforeSeq: 100 });
      expect(snapshot.wakes.find((wake) => wake.seq === request.message.seq)?.status).toBe(
        "blocked",
      );
      expect(snapshot.messages.some((message) => message.systemKind === "wake-blocked")).toBe(
        false,
      );

      const user = yield* userAsks(["codex"], "Check the expiry window.");
      yield* settle;
      const first = fake.deliveries(codex)[0]!.text;
      expect(first).toContain(`Woken by the user's message #${user.message.seq}.`);
      expect(first).not.toContain(`Answer #${request.message.seq}`);

      fake.finish(codex);
      yield* rooms.updateMember({
        roomId: room,
        threadId: codex,
        action: { type: "wake-blocked", seq: request.message.seq },
      });
      yield* settle;
      expect(fake.deliveries(codex)[1]!.text).toContain(`Answer #${request.message.seq}`);
    }).pipe(Effect.provide(layerFor(fake)));
  });

  it.effect("a notify wakes whom it mentions without asking, and passes settled members by", () => {
    const fake = makeFakeRoomThreads();
    fake.addGroup(room, "Room");
    const claude = fake.addThread("thread-claude", {
      taskGroupId: room,
      model: "claude-opus-5-5",
      worktreePath: "/w/claude",
    });
    const codex = fake.addThread("thread-codex", { taskGroupId: room, worktreePath: "/w/codex" });
    // Named codex-2, after its model.
    const settledCodex = fake.addThread("thread-codex-2", {
      taskGroupId: room,
      worktreePath: "/w/codex-2",
    });
    return Effect.gen(function* () {
      const { rooms } = yield* services;
      yield* rooms.open({ roomId: room });
      fake.setShell(settledCodex, { settledOverride: "settled" });

      const notice = yield* memberPosts(claude, {
        kind: "notify",
        mentions: ["codex", "codex-2"],
        text: "SESSION_TTL is now SESSION_TTL_MS on feat/session.",
      });
      expect(notice.woken).toEqual([{ handle: "codex", outcome: "queued" }]);
      yield* settle;
      expect(fake.deliveries(settledCodex)).toHaveLength(0);
      const text = fake.deliveries(codex)[0]!.text;
      expect(text).toContain(
        `Woken by @claude's notify #${notice.message.seq}, which needs no reply.`,
      );
      expect(text).not.toContain(`Answer #${notice.message.seq}`);

      // Its turn ends without a reply, and nothing reminds it.
      fake.finish(codex);
      yield* settle;
      yield* settle;
      expect(fake.deliveries(codex)).toHaveLength(1);
    }).pipe(Effect.provide(layerFor(fake)));
  });

  it.effect("past the budget the room pauses; nothing goes out until the user continues", () => {
    const fake = makeFakeRoomThreads();
    fake.addGroup(room, "Room");
    const claude = fake.addThread("thread-claude", { taskGroupId: room, model: "claude-opus-5-5" });
    const codex = fake.addThread("thread-codex", { taskGroupId: room, worktreePath: "/w/codex" });
    return Effect.gen(function* () {
      const { rooms, store } = yield* services;
      yield* rooms.open({ roomId: room });
      const before = (yield* store.getState(room))!;
      yield* rooms.control({
        roomId: room,
        operationId: "budget",
        expectedVersion: before.version,
        action: { type: "set-budget", budgetPerBatch: 1 },
      });
      yield* userAsks(["claude"]);
      yield* settle;
      fake.finish(claude);
      yield* memberPosts(claude, { kind: "request", mentions: ["codex"] });
      const held = yield* memberPosts(codex, { kind: "request", mentions: ["claude"] });
      expect(held.woken).toEqual([{ handle: "claude", outcome: "held-by-budget" }]);
      const paused = (yield* store.getState(room))!;
      expect(paused.pauseReason).toBe("budget");
      yield* settle;
      expect(fake.deliveries(codex)).toHaveLength(0);

      const stale = yield* rooms
        .control({
          roomId: room,
          operationId: "late-resume",
          expectedVersion: before.version,
          action: { type: "resume" },
        })
        .pipe(Effect.flip);
      expect(stale.reason).toBe("stale");
      yield* rooms.control({
        roomId: room,
        operationId: "resume",
        expectedVersion: paused.version,
        action: { type: "resume" },
      });
      yield* settle;
      expect(fake.deliveries(codex)).toHaveLength(1);
      expect(fake.deliveries(claude)).toHaveLength(2);
    }).pipe(Effect.provide(layerFor(fake)));
  });

  it.effect(
    "leaving drops a member's wakes; joining again starts fresh; an archived group lapses",
    () => {
      const fake = makeFakeRoomThreads();
      const other = TaskGroupId.make("other-room");
      fake.addGroup(room, "Room");
      fake.addGroup(other, "Other");
      const codex = fake.addThread("thread-codex", { taskGroupId: room });
      const claude = fake.addThread("thread-claude", {
        taskGroupId: room,
        model: "claude-opus-5-5",
      });
      return Effect.gen(function* () {
        const { rooms, store } = yield* services;
        yield* rooms.open({ roomId: room });
        yield* rooms.open({ roomId: other });
        fake.userTurn(codex, "busy");
        yield* userAsks(["codex"]);
        fake.setShell(codex, { taskGroupId: null });
        yield* rooms.reconcileThread(codex);
        fake.setShell(codex, { taskGroupId: room });
        yield* rooms.reconcileThread(codex);
        const member = (yield* store.listMembers(room)).find((m) => m.threadId === codex)!;
        expect(member.generation).toBe(2);
        fake.finish(codex);
        yield* settle;
        expect(fake.deliveries(codex)).toHaveLength(0);

        // A run working for this room keeps belonging to it after the member moves rooms.
        yield* userAsks(["codex"]);
        yield* settle;
        const roomRun = fake.activeRun(codex)!;
        fake.setShell(codex, { taskGroupId: other });
        yield* rooms.reconcileThread(codex);
        const otherState = (yield* store.getState(other))!;
        yield* rooms.control({
          roomId: other,
          operationId: "stop-other",
          expectedVersion: otherState.version,
          action: { type: "stop" },
        });
        expect(fake.run(codex, roomRun.id)?.status).toBe("running");

        fake.userTurn(claude, "busy");
        yield* userAsks(["claude"]);
        fake.archiveGroup(room);
        fake.finish(claude);
        yield* settle;
        expect(fake.deliveries(claude)).toHaveLength(0);
        const lapsed = yield* store.memberWakes({ roomId: room, threadId: claude, generation: 1 }, [
          "released",
        ]);
        expect(lapsed.map((wake) => wake.reason)).toEqual(["group-archived"]);
      }).pipe(Effect.provide(layerFor(fake)));
    },
  );

  it.effect(
    "stop ends the room's runs but not private ones, and a cancelled delivery comes back",
    () => {
      const fake = makeFakeRoomThreads();
      fake.addGroup(room, "Room");
      const codex = fake.addThread("thread-codex", { taskGroupId: room });
      const claude = fake.addThread("thread-claude", {
        taskGroupId: room,
        model: "claude-opus-5-5",
        worktreePath: "/w/claude",
      });
      const gemini = fake.addThread("thread-gemini", {
        taskGroupId: room,
        model: "gemini-4",
        worktreePath: "/w/gemini",
      });
      return Effect.gen(function* () {
        const { rooms, store } = yield* services;
        yield* rooms.open({ roomId: room });
        const privateRun = fake.userTurn(gemini, "private work");
        // The user starts a turn in codex just as its delivery is sent, so the delivery queues.
        fake.beforeNextSend((threadId) => fake.userTurn(threadId, "typed at the same time"));
        const asked = yield* userAsks(["codex"], "Please bump the version.");
        yield* settle;
        expect(yield* deliveryStatuses(codex)).toEqual(["sent"]);
        fake.cancelQueued(codex);
        yield* settle;
        expect(yield* deliveryStatuses(codex)).toEqual(["cancelled"]);
        fake.finish(codex);
        yield* settle;
        expect(fake.deliveries(codex)).toHaveLength(2);
        expect(fake.deliveries(codex)[1]!.text).toContain(`#${asked.message.seq} user`);

        yield* userAsks(["claude"]);
        yield* settle;
        const claudeRun = fake.activeRun(claude)!;
        const state = (yield* store.getState(room))!;
        yield* rooms.control({
          roomId: room,
          operationId: "stop",
          expectedVersion: state.version,
          action: { type: "stop" },
        });
        expect(fake.run(claude, claudeRun.id)?.status).toBe("interrupted");
        expect(fake.run(gemini, privateRun.id)?.status).toBe("running");
      }).pipe(Effect.provide(layerFor(fake)));
    },
  );

  it.effect("writers in one checkout start together, each told whom it shares it with", () => {
    const fake = makeFakeRoomThreads();
    fake.addGroup(room, "Room");
    const claude = fake.addThread("thread-claude", { taskGroupId: room, model: "claude-opus-5-5" });
    const codex = fake.addThread("thread-codex", { taskGroupId: room });
    const gemini = fake.addThread("thread-gemini", { taskGroupId: room, model: "gemini-4" });
    return Effect.gen(function* () {
      const { rooms } = yield* services;
      yield* rooms.open({ roomId: room });
      // A turn the user started in a member's own thread holds no one either.
      fake.userTurn(gemini, "private work in the shared checkout");
      yield* userAsks(["claude", "codex"]);
      yield* settle;
      expect(fake.deliveries(claude)).toHaveLength(1);
      expect(fake.deliveries(codex)).toHaveLength(1);
      expect(fake.deliveries(codex)[0]!.text).toContain(
        '@claude (task "thread-claude", claude-opus-5-5, shares your checkout, writer)',
      );
      expect(fake.deliveries(codex)[0]!.text).toContain(
        '@gemini (task "thread-gemini", gemini-4, shares your checkout, writer)',
      );
    }).pipe(Effect.provide(layerFor(fake)));
  });

  it.effect(
    "omits idle settled members from the digest roster and room_read, and names what the rest work on",
    () => {
      const fake = makeFakeRoomThreads();
      fake.addGroup(room, "Room");
      const settledThreads = Array.from({ length: 8 }, (_, index) =>
        fake.addThread(`thread-old-${index}`, { taskGroupId: room, model: "gemini-4" }),
      );
      const settledBusy = fake.addThread("thread-settled-busy", {
        taskGroupId: room,
        model: "gemini-4",
      });
      const claude = fake.addThread("thread-claude", {
        taskGroupId: room,
        model: "claude-opus-5-5",
      });
      const codex = fake.addThread("thread-codex", { taskGroupId: room });
      return Effect.gen(function* () {
        const { rooms } = yield* services;
        yield* rooms.open({ roomId: room });
        for (const id of settledThreads) fake.setShell(id, { settledOverride: "settled" });
        fake.setShell(settledBusy, { settledOverride: "settled", title: "Push MR-1" });
        fake.setShell(claude, { title: "Review the auth middleware" });
        fake.userTurn(settledBusy, "finishing up");

        yield* userAsks(["codex"], "Check the branch.");
        yield* settle;
        const delivery = fake.deliveries(codex)[0]!.text;
        expect(delivery).toContain(
          '@claude (task "Review the auth middleware", claude-opus-5-5, shares your checkout, writer)',
        );
        expect(delivery).toContain(
          '@gemini-9 (task "Push MR-1", gemini-4, shares your checkout, writer)',
        );
        expect(delivery).not.toContain("@gemini (");
        expect(delivery).not.toContain("@gemini-8");
        expect(delivery).not.toContain(" …]");

        const read = yield* rooms.readAsMember({ threadId: codex });
        expect(read.members).toEqual([
          '@claude (task "Review the auth middleware", claude-opus-5-5, shares your checkout, writer)',
          '@codex (task "thread-codex", gpt-6.2, project checkout, writer)',
          '@gemini-9 (task "Push MR-1", gemini-4, shares your checkout, writer)',
        ]);
      }).pipe(Effect.provide(layerFor(fake)));
    },
  );

  it.effect(
    "joining revokes a guest link, and room history keeps blocking new ones after leaving",
    () => {
      const fake = makeFakeRoomThreads();
      fake.addGroup(room, "Room");
      const codex = fake.addThread("thread-codex", { taskGroupId: room, guestShare: true });
      const outsider = fake.addThread("thread-outsider");
      return Effect.gen(function* () {
        const { rooms } = yield* services;
        yield* rooms.open({ roomId: room });
        expect(fake.guestShare(codex)).toBe(false);
        yield* userAsks(["codex"]);
        yield* settle;
        fake.setShell(codex, { taskGroupId: null });
        yield* rooms.reconcileThread(codex);
        expect(yield* rooms.hasRoomHistory(codex)).toBe(true);
        expect(yield* rooms.hasRoomHistory(outsider)).toBe(false);
        fake.setShell(outsider, {
          forkedFrom: { type: "run", threadId: codex, runId: RunId.make("run-1") },
        });
        expect(yield* rooms.hasRoomHistory(outsider)).toBe(true);
      }).pipe(Effect.provide(layerFor(fake)));
    },
  );

  it.effect("a cold subscription opens with one page and cuts long messages for the wire", () => {
    const fake = makeFakeRoomThreads();
    fake.addGroup(room, "Room");
    return Effect.gen(function* () {
      const { rooms } = yield* services;
      yield* rooms.open({ roomId: room });
      const long = "界".repeat(ROOM_MESSAGE_MAX_CHARS);
      for (let index = 0; index < ROOM_PAGE_MESSAGES + 10; index++) {
        yield* rooms.post({
          roomId: room,
          messageId: nextId(),
          text: index === 0 ? long : `note ${index}`,
        });
      }
      const first = yield* rooms.subscribe({ roomId: room }).pipe(Stream.take(1), Stream.runHead);
      const snapshot = Option.getOrThrow(first);
      if (snapshot.type !== "snapshot") return yield* Effect.die("expected a snapshot");
      expect(snapshot.snapshot.messages).toHaveLength(ROOM_PAGE_MESSAGES);
      expect(snapshot.snapshot.hasEarlier).toBe(true);

      const page = yield* rooms.history({
        roomId: room,
        beforeSeq: snapshot.snapshot.messages[0]!.seq,
      });
      const cut = page.messages.find((message) => message.truncated === true)!;
      expect(new TextEncoder().encode(cut.text).length).toBeLessThanOrEqual(
        ROOM_WIRE_TEXT_MAX_BYTES,
      );
      expect((yield* rooms.getMessage({ roomId: room, seq: cut.seq })).text).toBe(long);
    }).pipe(Effect.provide(layerFor(fake)));
  });
});

describe("inviting a model", () => {
  const invitation = (handle: string): RoomPostInput => ({
    roomId: room,
    messageId: nextId(),
    text: `@${handle} review expiry.ts`,
    invites: [
      {
        threadId: ThreadId.make(`thread-invited-${handle}`),
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.2-sol" },
        handle,
        title: "Review expiry.ts",
      },
    ],
  });

  it.effect("starts the model's thread where the first member works, then wakes it", () => {
    const fake = makeFakeRoomThreads();
    fake.addGroup(room, "Auth refactor");
    const claude = fake.addThread("thread-claude", {
      taskGroupId: room,
      model: "claude-opus-5-5",
      worktreePath: "/w/auth",
      runtimeMode: "auto-accept-edits",
    });
    return Effect.gen(function* () {
      const { rooms, store } = yield* services;
      yield* rooms.open({ roomId: room });
      const input = invitation("codex");
      const invited = input.invites![0]!.threadId;
      const posted = yield* rooms.post(input);

      expect(posted.message.mentions).toEqual(["codex"]);
      expect((yield* store.memberOf(invited))?.handle).toBe("codex");
      expect(fake.shell(invited)).toMatchObject({
        taskGroupId: room,
        title: "Review expiry.ts",
        modelSelection: { model: "gpt-6.2-sol" },
        worktreePath: "/w/auth",
        runtimeMode: "auto-accept-edits",
        interactionMode: "default",
      });
      yield* settle;
      expect(fake.deliveries(invited)).toHaveLength(1);
      expect(fake.deliveries(invited)[0]!.text).toContain("review expiry.ts");
      expect(fake.deliveries(claude)).toHaveLength(0);

      // A retry posts once and starts no second thread.
      yield* rooms.post(input);
      expect(yield* store.listMembers(room)).toHaveLength(2);
      expect(fake.acceptedCount()).toBe(2);
    }).pipe(Effect.provide(layerFor(fake)));
  });

  it.effect("wakes only the new member when someone holds the handle it asked for", () => {
    const fake = makeFakeRoomThreads();
    fake.addGroup(room, "Auth refactor");
    const codex = fake.addThread("thread-codex", { taskGroupId: room });
    return Effect.gen(function* () {
      const { rooms, store } = yield* services;
      yield* rooms.open({ roomId: room });
      const input = invitation("codex");
      const posted = yield* rooms.post(input);

      expect((yield* store.memberOf(input.invites![0]!.threadId))?.handle).toBe("codex-2");
      expect(posted.message.mentions).toEqual(["codex-2"]);
      expect(posted.message.text).toBe("@codex-2 review expiry.ts");
      yield* settle;
      expect(fake.deliveries(codex)).toHaveLength(0);
    }).pipe(Effect.provide(layerFor(fake)));
  });

  it.effect("needs a member to work beside", () => {
    const fake = makeFakeRoomThreads();
    fake.addGroup(room, "Empty");
    return Effect.gen(function* () {
      const { rooms } = yield* services;
      yield* rooms.open({ roomId: room });
      const failure = yield* Effect.flip(rooms.post(invitation("codex")));
      expect(failure.reason).toBe("invalid");
      expect(fake.acceptedCount()).toBe(0);
    }).pipe(Effect.provide(layerFor(fake)));
  });
});

describe("the user's messages and the notice", () => {
  it.effect("a mention later in the text wakes no one, and the room opens with its notice", () => {
    const fake = makeFakeRoomThreads();
    fake.addGroup(room, "Auth refactor");
    const claude = fake.addThread("thread-claude", { taskGroupId: room, model: "claude-opus-5-5" });
    const codex = fake.addThread("thread-codex", { taskGroupId: room });
    return Effect.gen(function* () {
      const { rooms } = yield* services;
      yield* rooms.open({ roomId: room });
      const posted = yield* rooms.post({
        roomId: room,
        messageId: nextId(),
        text: "@claude Split session.ts; ask @codex if the tests break.",
      });
      expect(posted.message.mentions).toEqual(["claude"]);
      yield* settle;
      expect(fake.deliveries(claude)).toHaveLength(1);
      expect(fake.deliveries(codex)).toHaveLength(0);
      expect(fake.deliveries(claude)[0]!.text).toContain(
        "Room notice (revision 1; room_set_notice changes it):\nSplit session.ts; ask @codex if the tests break.",
      );

      const edited = yield* rooms.setNotice({
        roomId: room,
        text: "@claude splits session.ts.",
        expectedRevision: 1,
      });
      expect(edited.revision).toBe(2);
      const opened = yield* rooms.subscribe({ roomId: room }).pipe(Stream.take(1), Stream.runHead);
      const snapshot = Option.getOrThrow(opened);
      expect(snapshot.type === "snapshot" && snapshot.snapshot.notice.text).toBe(
        "@claude splits session.ts.",
      );
      const stale = yield* Effect.flip(
        rooms.setNotice({ roomId: room, text: "Other.", expectedRevision: 1 }),
      );
      expect(stale.reason).toBe("invalid");
    }).pipe(Effect.provide(layerFor(fake)));
  });

  it.effect(
    "a notice is capped in UTF-8 bytes, so a CJK notice under the length still fails",
    () => {
      const fake = makeFakeRoomThreads();
      fake.addGroup(room, "Auth refactor");
      fake.addThread("thread-claude", { taskGroupId: room, model: "claude-opus-5-5" });
      return Effect.gen(function* () {
        const { rooms } = yield* services;
        yield* rooms.open({ roomId: room });
        const text = "模型切换".repeat(800);
        expect(text.length).toBeLessThan(ROOM_NOTICE_MAX_BYTES);
        const failure = yield* Effect.flip(
          rooms.setNotice({ roomId: room, text, expectedRevision: 0 }),
        );
        expect(failure.reason).toBe("invalid");
        expect(failure.message).toContain("shared folder");
        const fits = yield* rooms.setNotice({
          roomId: room,
          text: text.slice(0, 1_000),
          expectedRevision: 0,
        });
        expect(fits.revision).toBe(1);
      }).pipe(Effect.provide(layerFor(fake)));
    },
  );
});

describe("room reminders", () => {
  it.effect(
    "a member's request its turn ended without answering wakes it once more, and only once",
    () => {
      const fake = makeFakeRoomThreads();
      fake.addGroup(room, "Auth refactor");
      const claude = fake.addThread("thread-claude", {
        taskGroupId: room,
        model: "claude-opus-5-5",
        worktreePath: "/w/claude",
      });
      const codex = fake.addThread("thread-codex", { taskGroupId: room, worktreePath: "/w/codex" });
      return Effect.gen(function* () {
        const { rooms, store } = yield* services;
        yield* rooms.open({ roomId: room });
        // The user's own message is answered in a final message, so it is never reminded.
        yield* userAsks(["claude"], "Split session.ts, then get it reviewed.");
        yield* settle;
        fake.finish(claude);
        yield* settle;
        expect(fake.deliveries(claude)).toHaveLength(1);

        const request = yield* memberPosts(claude, {
          kind: "request",
          mentions: ["codex"],
          text: "Is clock skew handled in expiry.ts on feat/session?",
        });
        yield* settle;
        const usedBefore = (yield* store.getState(room))!.batch!.used;
        fake.finish(codex);
        yield* settle;
        expect(fake.deliveries(codex)).toHaveLength(2);
        const reminder = fake.deliveries(codex)[1]!.text;
        expect(reminder).toContain(`Woken by @claude's request #${request.message.seq}.`);
        expect(reminder).toContain(
          `Answer #${request.message.seq} with room_post(replyTo:${request.message.seq}).`,
        );
        expect((yield* store.getState(room))!.batch!.used).toBe(usedBefore + 1);

        // Unanswered again: no second reminder.
        fake.finish(codex);
        yield* settle;
        yield* settle;
        expect(fake.deliveries(codex)).toHaveLength(2);
        const [wake] = (yield* store.listWakes({ roomId: room })).filter(
          (candidate) => candidate.seq === request.message.seq && candidate.threadId === codex,
        );
        expect(wake).toMatchObject({ status: "delivered", reason: "reminder" });
      }).pipe(Effect.provide(layerFor(fake)));
    },
  );

  it.effect("no reminder after a reply, a stopped turn, or a spent budget", () => {
    const fake = makeFakeRoomThreads();
    fake.addGroup(room, "Auth refactor");
    const claude = fake.addThread("thread-claude", {
      taskGroupId: room,
      model: "claude-opus-5-5",
      worktreePath: "/w/claude",
    });
    const codex = fake.addThread("thread-codex", { taskGroupId: room, worktreePath: "/w/codex" });
    return Effect.gen(function* () {
      const { rooms, store } = yield* services;
      yield* rooms.open({ roomId: room });
      yield* userAsks(["claude"], "Get the expiry logic reviewed.");
      yield* settle;
      fake.finish(claude);
      yield* settle;

      // Answered before its turn ended.
      const answered = yield* memberPosts(claude, {
        kind: "request",
        mentions: ["codex"],
        text: "Is clock skew handled?",
      });
      yield* settle;
      yield* memberPosts(codex, {
        kind: "notify",
        replyTo: answered.message.seq,
        text: "Yes, 30s.",
      });
      fake.finish(codex);
      yield* settle;
      expect(fake.deliveries(codex)).toHaveLength(1);
      fake.finish(claude);
      yield* settle;

      // Stopped by the user.
      yield* memberPosts(claude, {
        kind: "request",
        mentions: ["codex"],
        text: "And the renew window?",
      });
      yield* settle;
      const state = (yield* store.getState(room))!;
      const stopped = yield* rooms.control({
        roomId: room,
        operationId: "stop",
        expectedVersion: state.version,
        action: { type: "stop" },
      });
      yield* settle;
      yield* rooms.control({
        roomId: room,
        operationId: "resume",
        expectedVersion: stopped.version,
        action: { type: "resume" },
      });
      yield* settle;
      expect(fake.deliveries(codex)).toHaveLength(2);

      // Out of budget.
      const spent = (yield* store.getState(room))!;
      yield* rooms.control({
        roomId: room,
        operationId: "budget",
        expectedVersion: spent.version,
        action: { type: "set-budget", budgetPerBatch: 1 },
      });
      yield* userAsks(["claude"], "One more round.");
      yield* settle;
      fake.finish(claude);
      yield* settle;
      yield* memberPosts(claude, {
        kind: "request",
        mentions: ["codex"],
        text: "Last check: the logout path?",
      });
      yield* settle;
      expect(fake.deliveries(codex)).toHaveLength(3);
      fake.finish(codex);
      yield* settle;
      yield* settle;
      expect(fake.deliveries(codex)).toHaveLength(3);
    }).pipe(Effect.provide(layerFor(fake)));
  });
});

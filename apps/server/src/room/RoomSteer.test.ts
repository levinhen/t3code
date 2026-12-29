import { describe, expect, it } from "@effect/vitest";
import { TaskGroupId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ChatAttachment, ChatAttachmentId } from "@t3tools/contracts/chatAttachment";
import { RoomMessageId } from "@t3tools/contracts/room";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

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
const nextId = () => RoomMessageId.make(`steer-m-${++messageCounter}`);

const layerFor = (fake: Fake) =>
  RoomDeliveryWorker.layer.pipe(
    Layer.provideMerge(RoomService.layer),
    Layer.provideMerge(RoomStore.layer),
    Layer.provideMerge(fake.layer),
    Layer.provide(ServerSettings.ServerSettingsService.layerTest({ roomsEnabled: true })),
    Layer.provide(SqlitePersistence.layerMemory),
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
    readonly text: string;
  },
) =>
  Effect.flatMap(RoomService.RoomService, (rooms) =>
    rooms.postAsMember({
      threadId,
      messageId: nextId(),
      text: asking(fields.mentions ?? [], fields.text),
      kind: fields.kind,
      replyTo: fields.replyTo ?? null,
      sourceRunId: null,
      senderLimits: fullAccess,
    }),
  );

/** Two sweeps: the first delivers, the second sees which deliveries started or ended. */
const settle = Effect.flatMap(RoomDeliveryWorker.RoomDeliveryWorker, (worker) =>
  worker.sweep.pipe(Effect.andThen(worker.sweep)),
);

const deliveries = (threadId: ThreadId) =>
  Effect.flatMap(RoomStore.RoomStore, (store) =>
    store
      .listDeliveries({ threadId })
      .pipe(
        Effect.map((list) =>
          list.map((d) => ({ mode: d.mode, status: d.status, fromSeq: d.fromSeq })),
        ),
      ),
  );

const memberOf = (threadId: ThreadId) =>
  Effect.flatMap(RoomService.RoomService, (rooms) => rooms.memberOf(threadId)).pipe(
    Effect.map((member) => member!),
  );

/**
 * claude asks codex while it keeps working on the user's task, so codex's reply arrives while
 * claude's room turn still runs.
 */
const askWhileWorking = (fake: Fake, claude: ThreadId, codex: ThreadId) =>
  Effect.gen(function* () {
    const rooms = yield* RoomService.RoomService;
    yield* rooms.open({ roomId: room });
    const task = yield* userAsks(["claude"], "Split session.ts and get the expiry logic checked.");
    yield* settle;
    const claudeRun = fake.activeRun(claude)!;
    const request = yield* memberPosts(claude, {
      kind: "request",
      mentions: ["codex"],
      replyTo: task.message.seq,
      text: "Is clock skew handled in session/expiry.ts on feat/session?",
    });
    yield* settle;
    fake.finish(codex);
    const reply = yield* memberPosts(codex, {
      kind: "notify",
      replyTo: request.message.seq,
      text: "Yes: expiry.ts allows 30s of skew.",
    });
    return { claudeRun, request, reply };
  });

describe("room steers", () => {
  it.effect("a reply joins the asker's running room turn and counts once that turn ends", () => {
    const fake = makeFakeRoomThreads();
    fake.addGroup(room, "Auth refactor");
    const claude = fake.addThread("thread-claude", {
      taskGroupId: room,
      model: "claude-opus-5-5",
      worktreePath: "/w/claude",
      steering: "active",
    });
    const codex = fake.addThread("thread-codex", { taskGroupId: room, worktreePath: "/w/codex" });
    return Effect.gen(function* () {
      const { claudeRun, reply } = yield* askWhileWorking(fake, claude, codex);
      expect(reply.woken).toEqual([{ handle: "claude", outcome: "queued" }]);
      yield* settle;
      const steers = fake.steers(claude);
      expect(steers).toHaveLength(1);
      expect(steers[0]!.text).toContain("Yes: expiry.ts allows 30s of skew.");
      // No new turn: the reply is in the turn that was already running.
      expect(fake.activeRun(claude)?.id).toBe(claudeRun.id);
      expect((yield* deliveries(claude)).map((d) => [d.mode, d.status])).toEqual([
        ["start", "consumed"],
        ["steer", "sent"],
      ]);

      fake.finish(claude);
      yield* settle;
      expect((yield* deliveries(claude)).map((d) => [d.mode, d.status])).toEqual([
        ["start", "finished"],
        ["steer", "finished"],
      ]);
      expect((yield* memberOf(claude)).deliveredSeq).toBe(reply.message.seq);
      expect(fake.activeRun(claude)).toBeNull();
    }).pipe(Effect.provide(layerFor(fake)));
  });

  it.effect("a steer the provider refuses stays unread and starts no turn of its own", () => {
    const fake = makeFakeRoomThreads();
    fake.addGroup(room, "Auth refactor");
    const claude = fake.addThread("thread-claude", {
      taskGroupId: room,
      model: "claude-opus-5-5",
      worktreePath: "/w/claude",
      steering: "active",
    });
    const codex = fake.addThread("thread-codex", { taskGroupId: room, worktreePath: "/w/codex" });
    return Effect.gen(function* () {
      const { claudeRun, reply } = yield* askWhileWorking(fake, claude, codex);
      fake.nextSteer("refused");
      yield* settle;
      expect(fake.steers(claude)).toHaveLength(0);
      expect(fake.activeRun(claude)?.id).toBe(claudeRun.id);
      const [, refused] = yield* deliveries(claude);
      expect(refused).toMatchObject({ mode: "steer", status: "cancelled" });
      // The refused run gets no second try while it runs.
      yield* settle;
      expect((yield* deliveries(claude)).length).toBe(2);

      fake.finish(claude);
      yield* settle;
      const after = yield* deliveries(claude);
      expect(after.at(-1)).toMatchObject({ mode: "start", fromSeq: refused!.fromSeq });
      expect(fake.deliveries(claude).at(-1)!.text).toContain("Yes: expiry.ts allows 30s of skew.");
      expect((yield* memberOf(claude)).deliveredSeq).toBe(reply.message.seq);
    }).pipe(Effect.provide(layerFor(fake)));
  });

  it.effect("a steer its turn ends without reading goes back for the next delivery", () => {
    const fake = makeFakeRoomThreads();
    fake.addGroup(room, "Auth refactor");
    const claude = fake.addThread("thread-claude", {
      taskGroupId: room,
      model: "claude-opus-5-5",
      worktreePath: "/w/claude",
      steering: "active",
    });
    const codex = fake.addThread("thread-codex", { taskGroupId: room, worktreePath: "/w/codex" });
    return Effect.gen(function* () {
      const { reply } = yield* askWhileWorking(fake, claude, codex);
      fake.nextSteer("pending");
      yield* settle;
      const [steer] = fake.steers(claude);
      expect(steer?.state).toBe("pending");
      const deliveredBefore = (yield* memberOf(claude)).deliveredSeq;

      // The turn ends with the steer unread; the orchestrator cancels it instead of requeueing it.
      fake.settleSteer(claude, steer!.messageId, "cancelled");
      fake.finish(claude);
      yield* settle;
      const list = yield* deliveries(claude);
      expect(list.map((d) => [d.mode, d.status])).toEqual([
        ["start", "finished"],
        ["steer", "cancelled"],
        ["start", "consumed"],
      ]);
      // The new turn starts where the unread steer did, so nothing is skipped.
      expect(list[2]!.fromSeq).toBe(list[1]!.fromSeq);
      expect(list[1]!.fromSeq).toBe(deliveredBefore + 1);
      expect(fake.deliveries(claude).at(-1)!.text).toContain("Yes: expiry.ts allows 30s of skew.");
      expect((yield* memberOf(claude)).deliveredSeq).toBe(reply.message.seq);
    }).pipe(Effect.provide(layerFor(fake)));
  });

  it.effect("never steers into a private turn or a provider that interrupts tools to steer", () => {
    const fake = makeFakeRoomThreads();
    fake.addGroup(room, "Room");
    const claude = fake.addThread("thread-claude", {
      taskGroupId: room,
      model: "claude-opus-5-5",
      worktreePath: "/w/claude",
      steering: "active",
    });
    const cursor = fake.addThread("thread-cursor", {
      taskGroupId: room,
      model: "cursor-fast",
      worktreePath: "/w/cursor",
      steering: "interrupts-tools",
    });
    return Effect.gen(function* () {
      const rooms = yield* RoomService.RoomService;
      yield* rooms.open({ roomId: room });
      const privateRun = fake.userTurn(claude, "a private question");
      const cursorHandle = (yield* memberOf(cursor)).handle;
      yield* userAsks(["claude", cursorHandle], "Both of you: look at the build.");
      yield* settle;
      // cursor was idle, so its turn started; claude's private turn gets nothing.
      expect(fake.steers(claude)).toHaveLength(0);
      expect(fake.run(claude, privateRun.id)?.status).toBe("running");
      expect(yield* deliveries(claude)).toEqual([]);

      const cursorRun = fake.activeRun(cursor)!;
      yield* userAsks([cursorHandle], "Also check the lockfile.");
      yield* settle;
      expect(fake.steers(cursor)).toHaveLength(0);
      expect((yield* deliveries(cursor)).map((d) => d.mode)).toEqual(["start"]);

      fake.finish(claude);
      fake.finish(cursor);
      yield* settle;
      expect((yield* deliveries(claude)).map((d) => [d.mode, d.status])).toEqual([
        ["start", "consumed"],
      ]);
      expect(fake.run(cursor, cursorRun.id)?.status).toBe("completed");
      expect((yield* deliveries(cursor)).map((d) => d.mode)).toEqual(["start", "start"]);
    }).pipe(Effect.provide(layerFor(fake)));
  });

  it.effect(
    "a member that moved rooms is not steered by either room into the old room's turn",
    () => {
      const fake = makeFakeRoomThreads();
      const other = TaskGroupId.make("other-room");
      fake.addGroup(room, "Room");
      fake.addGroup(other, "Other");
      const claude = fake.addThread("thread-claude", {
        taskGroupId: room,
        model: "claude-opus-5-5",
        steering: "active",
      });
      return Effect.gen(function* () {
        const rooms = yield* RoomService.RoomService;
        yield* rooms.open({ roomId: room });
        yield* rooms.open({ roomId: other });
        yield* userAsks(["claude"]);
        yield* settle;
        const oldRoomRun = fake.activeRun(claude)!;
        fake.setShell(claude, { taskGroupId: other });
        yield* rooms.reconcileThread(claude);
        yield* rooms.post({
          roomId: other,
          messageId: nextId(),
          text: "@claude Welcome; what are you on?",
        });
        yield* settle;
        expect(fake.steers(claude)).toHaveLength(0);
        expect(fake.activeRun(claude)?.id).toBe(oldRoomRun.id);

        fake.finish(claude);
        yield* settle;
        const store = yield* RoomStore.RoomStore;
        const toOther = (yield* store.listDeliveries({ roomId: other })).map((d) => d.mode);
        expect(toOther).toEqual(["start"]);
      }).pipe(Effect.provide(layerFor(fake)));
    },
  );

  it.effect("a server update's continuation of a room turn still takes the room's steers", () => {
    const fake = makeFakeRoomThreads();
    fake.addGroup(room, "Auth refactor");
    const claude = fake.addThread("thread-claude", {
      taskGroupId: room,
      model: "claude-opus-5-5",
      worktreePath: "/w/claude",
      steering: "active",
    });
    const codex = fake.addThread("thread-codex", { taskGroupId: room, worktreePath: "/w/codex" });
    return Effect.gen(function* () {
      const { claudeRun } = yield* askWhileWorking(fake, claude, codex);
      const continued = fake.restartContinuation(claude);
      expect(continued.restartContinuationOfRunId).toBe(claudeRun.id);
      yield* settle;
      expect(fake.steers(claude)).toHaveLength(1);
      expect(fake.activeRun(claude)?.id).toBe(continued.id);
      const store = yield* RoomStore.RoomStore;
      const steer = (yield* store.listDeliveries({ threadId: claude })).at(-1)!;
      expect(steer.targetRunId).toBe(continued.id);
    }).pipe(Effect.provide(layerFor(fake)));
  });

  it.effect("stopping room work leaves an unread steer for after the user continues", () => {
    const fake = makeFakeRoomThreads();
    fake.addGroup(room, "Auth refactor");
    const claude = fake.addThread("thread-claude", {
      taskGroupId: room,
      model: "claude-opus-5-5",
      worktreePath: "/w/claude",
      steering: "active",
    });
    const codex = fake.addThread("thread-codex", { taskGroupId: room, worktreePath: "/w/codex" });
    return Effect.gen(function* () {
      const { claudeRun, reply } = yield* askWhileWorking(fake, claude, codex);
      fake.nextSteer("pending");
      yield* settle;
      const [steer] = fake.steers(claude);
      const rooms = yield* RoomService.RoomService;
      const store = yield* RoomStore.RoomStore;
      const stopped = yield* rooms.control({
        roomId: room,
        operationId: "stop",
        expectedVersion: (yield* store.getState(room))!.version,
        action: { type: "stop" },
      });
      expect(fake.run(claude, claudeRun.id)?.status).toBe("interrupted");
      // Stop drops the steer it reached before the provider read it.
      fake.settleSteer(claude, steer!.messageId, "cancelled");
      yield* settle;
      expect((yield* deliveries(claude)).map((d) => [d.mode, d.status])).toEqual([
        ["start", "finished"],
        ["steer", "cancelled"],
      ]);
      expect(fake.activeRun(claude)).toBeNull();

      yield* rooms.control({
        roomId: room,
        operationId: "resume",
        expectedVersion: stopped.version,
        action: { type: "resume" },
      });
      yield* settle;
      expect(fake.deliveries(claude).at(-1)!.text).toContain("Yes: expiry.ts allows 30s of skew.");
      expect((yield* memberOf(claude)).deliveredSeq).toBeGreaterThanOrEqual(reply.message.seq);
    }).pipe(Effect.provide(layerFor(fake)));
  });

  it.effect(
    "a member gets the files of the user's messages that woke it, and steers only if it can take them",
    () => {
      const fake = makeFakeRoomThreads();
      fake.addGroup(room, "Auth refactor");
      const claude = fake.addThread("thread-claude", {
        taskGroupId: room,
        model: "claude-opus-5-5",
        worktreePath: "/w/claude",
        steering: "active",
        steerAttachments: false,
      });
      const codex = fake.addThread("thread-codex", { taskGroupId: room, worktreePath: "/w/codex" });
      const screenshot: ChatAttachment = {
        type: "image",
        id: ChatAttachmentId.make("room-a1b2"),
        name: "login-error.png",
        mimeType: "image/png",
        sizeBytes: 1234,
      };
      return Effect.gen(function* () {
        const rooms = yield* RoomService.RoomService;
        yield* rooms.open({ roomId: room });
        const posted = yield* rooms.post({
          roomId: room,
          messageId: nextId(),
          text: "@claude This is the error after login.",
          attachments: [screenshot],
        });
        expect(posted.message.attachments?.map((attachment) => attachment.name)).toEqual([
          "login-error.png",
        ]);
        yield* settle;
        expect(fake.deliveredAttachments(claude)).toEqual([["login-error.png"]]);

        // codex reads the same message later, but it did not wake codex, so its file stays out.
        yield* userAsks(["codex"], "Can you check the session cookie?");
        yield* settle;
        expect(fake.deliveredAttachments(codex)).toEqual([[]]);
        expect(fake.deliveries(codex)[0]!.text).toContain("This is the error after login.");

        // claude is busy with the room's turn, and its session would restart the turn for a file.
        yield* rooms.post({
          roomId: room,
          messageId: nextId(),
          text: "@claude And this one is from Safari.",
          attachments: [
            { ...screenshot, id: ChatAttachmentId.make("room-c3d4"), name: "safari.png" },
          ],
        });
        yield* settle;
        expect(fake.steers(claude)).toHaveLength(0);
        fake.finish(claude);
        yield* settle;
        expect(fake.deliveredAttachments(claude)).toEqual([["login-error.png"], ["safari.png"]]);
      }).pipe(Effect.provide(layerFor(fake)));
    },
  );
});

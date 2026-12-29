import { assert, it } from "@effect/vitest";
import { TaskGroupId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type RoomMentions, RoomDeliveryId, RoomMessage, RoomMessageId, RoomState, RoomWake } from "@t3tools/contracts/room";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as RoomStore from "./RoomStore.ts";

const layer = RoomStore.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory));
const encodeState = Schema.encodeUnknownEffect(RoomState);
const encodeMessage = Schema.encodeUnknownEffect(RoomMessage);
const encodeWakes = Schema.encodeUnknownEffect(Schema.Array(RoomWake));

const roomId = TaskGroupId.make("room");
const claude = ThreadId.make("thread-claude");
const codex = ThreadId.make("thread-codex");
const now = "2026-11-30T00:00:00.000Z";
const limits = { runtimeMode: "full-access", interactionMode: "default" } as const;

const setup = Effect.gen(function* () {
  const store = yield* RoomStore.RoomStore;
  yield* store.open(roomId, now);
  const a = yield* store.join({ roomId, threadId: claude, handle: "claude", now });
  const b = yield* store.join({ roomId, threadId: codex, handle: "codex", now });
  return { store, claudeGen: a!.member.generation, codexGen: b!.member.generation };
});

const userPost = (id: string, mentions: RoomMentions = []) => ({
  roomId,
  messageId: RoomMessageId.make(id),
  author: { type: "user" } as const,
  kind: "request" as const,
  mentions,
  replyTo: null,
  text: `user ${id}`,
  now,
});

const agentPost = (
  id: string,
  threadId: ThreadId,
  handle: string,
  fields: { kind?: "notify" | "request"; mentions?: RoomMentions; replyTo?: number | null } = {},
) => ({
  roomId,
  messageId: RoomMessageId.make(id),
  author: {
    type: "agent",
    threadId,
    generation: 1,
    handle,
    model: null,
    sourceRunId: null,
    senderLimits: limits,
  } as const,
  kind: fields.kind ?? "request",
  mentions: fields.mentions ?? [],
  replyTo: fields.replyTo ?? null,
  text: `${handle} ${id}`,
  now,
});

it.effect("a user request opens a batch, seeds the notice and wakes every member", () =>
  Effect.gen(function* () {
    const { store } = yield* setup;
    const { message, wakes, notice } = yield* store.post({
      ...userPost("u1"),
      text: "@all Make session expiry configurable.",
    });
    const state = (yield* store.getState(roomId))!;
    assert.deepStrictEqual(notice, {
      text: "Make session expiry configurable.",
      revision: 1,
      updatedAt: now,
    });
    assert.deepStrictEqual(yield* store.getNotice(roomId), notice);
    assert.deepStrictEqual(state.batch, { seq: message.seq, granted: 8, used: 0 });
    assert.deepStrictEqual(
      wakes.map((wake) => [wake.threadId, wake.status, wake.batchSeq]),
      [
        [claude, "reserved", message.seq],
        [codex, "reserved", message.seq],
      ],
    );
  }).pipe(Effect.provide(layer)),
);

it.effect("a new room and a member's post before the user's first message fit the wire", () =>
  Effect.gen(function* () {
    const { store } = yield* setup;
    const state = (yield* store.getState(roomId))!;
    assert.deepStrictEqual(state.batch, { seq: 0, granted: 8, used: 0 });
    const posted = yield* store.post(agentPost("a1", claude, "claude", { mentions: ["codex"] }));
    assert.strictEqual(posted.message.batchSeq, 0);
    yield* encodeState(state);
    yield* encodeMessage(posted.message);
    yield* encodeWakes(posted.wakes);
  }).pipe(Effect.provide(layer)),
);

it.effect("a retry posts once and a changed retry is refused", () =>
  Effect.gen(function* () {
    const { store } = yield* setup;
    const first = yield* store.post(userPost("same"));
    const again = yield* store.post(userPost("same"));
    assert.isTrue(again.replayed);
    assert.strictEqual(again.message.seq, first.message.seq);
    const changed = yield* store.post({ ...userPost("same"), text: "different" }).pipe(Effect.flip);
    assert.strictEqual(changed._tag === "RoomError" && changed.reason, "conflict");
  }).pipe(Effect.provide(layer)),
);

it.effect("member wakes spend the batch, hold past it, and continue once the user does", () =>
  Effect.gen(function* () {
    const { store } = yield* setup;
    const open = yield* store.post(userPost("u1", ["claude"]));
    yield* store.control({
      roomId,
      operationId: "budget",
      expectedVersion: (yield* store.getState(roomId))!.version,
      action: { type: "set-budget", budgetPerBatch: 2 },
      now,
    });
    // set-budget applies to batches opened after it.
    const batch = yield* store.post(userPost("u2", ["claude"]));
    const r1 = yield* store.post(agentPost("a1", claude, "claude", { mentions: ["codex"] }));
    const r2 = yield* store.post(agentPost("a2", codex, "codex", { mentions: ["claude"] }));
    const r3 = yield* store.post(agentPost("a3", claude, "claude", { mentions: ["codex"] }));
    assert.deepStrictEqual(
      [r1, r2, r3].map((result) => result.wakes[0]?.status),
      ["reserved", "reserved", "held"],
    );
    assert.strictEqual(r3.notices[0]?.systemKind, "budget-reached");
    let state = (yield* store.getState(roomId))!;
    assert.strictEqual(state.pauseReason, "budget");
    assert.deepStrictEqual(yield* store.pendingMembers(), []);

    // A late reply to the first batch's request bills that batch, not the paused one.
    const late = yield* store.post(
      agentPost("late", claude, "claude", { kind: "notify", replyTo: open.message.seq }),
    );
    assert.strictEqual(late.message.batchSeq, open.message.seq);

    const resumed = yield* store.control({
      roomId,
      operationId: "resume",
      expectedVersion: state.version,
      action: { type: "resume" },
      now,
    });
    assert.strictEqual(resumed?.type, "applied");
    state = (yield* store.getState(roomId))!;
    assert.strictEqual(state.pausedAt, null);
    assert.deepStrictEqual(state.batch, { seq: batch.message.seq, granted: 4, used: 3 });
    const wakes = yield* store.listWakes({
      roomId,
      fromSeq: r3.message.seq,
      throughSeq: r3.message.seq,
    });
    assert.strictEqual(wakes[0]?.status, "reserved");

    // Past the budget again, a message the user sends in a member's own thread continues it too.
    yield* store.post(agentPost("a4", codex, "codex", { mentions: ["claude"] }));
    const r5 = yield* store.post(agentPost("a5", claude, "claude", { mentions: ["codex"] }));
    assert.strictEqual(r5.wakes[0]?.status, "held");
    const message = { roomId, messageId: "own-thread", now };
    assert.strictEqual(yield* store.replenishBudget(message), true);
    assert.strictEqual(yield* store.replenishBudget(message), false);
    state = (yield* store.getState(roomId))!;
    assert.strictEqual(state.pausedAt, null);
    assert.deepStrictEqual(state.batch, { seq: batch.message.seq, granted: 6, used: 5 });
  }).pipe(Effect.provide(layer)),
);

it.effect("the user answering a notice in a paused room wakes its author in a new round", () =>
  Effect.gen(function* () {
    const { store } = yield* setup;
    yield* store.post(userPost("u1", ["claude"]));
    const notice = yield* store.post(agentPost("a1", claude, "claude", { kind: "notify" }));
    yield* store.control({
      roomId,
      operationId: "pause",
      expectedVersion: (yield* store.getState(roomId))!.version,
      action: { type: "pause" },
      now,
    });
    const reply = yield* store.post({ ...userPost("u2"), replyTo: notice.message.seq });
    assert.deepStrictEqual(
      reply.wakes.map((wake) => wake.threadId),
      [claude],
    );
    const state = (yield* store.getState(roomId))!;
    assert.strictEqual(state.pausedAt, null);
    assert.deepStrictEqual(state.batch, { seq: reply.message.seq, granted: 8, used: 0 });
  }).pipe(Effect.provide(layer)),
);

it.effect("a control command from a stale view is refused and a retry replays", () =>
  Effect.gen(function* () {
    const { store } = yield* setup;
    const version = (yield* store.getState(roomId))!.version;
    const pause = { roomId, operationId: "op-pause", expectedVersion: version, now } as const;
    const applied = yield* store.control({ ...pause, action: { type: "pause" } });
    assert.strictEqual(applied?.type, "applied");
    const replay = yield* store.control({ ...pause, action: { type: "pause" } });
    assert.strictEqual(replay?.type, "replayed");
    const stale = yield* store.control({
      roomId,
      operationId: "op-resume",
      expectedVersion: version,
      action: { type: "resume" },
      now,
    });
    assert.strictEqual(stale?.type, "stale");
  }).pipe(Effect.provide(layer)),
);

it.effect("one delivery at a time per member; a cancelled one hands its wakes back", () =>
  Effect.gen(function* () {
    const { store, codexGen } = yield* setup;
    const posted = yield* store.post(userPost("u1", ["codex"]));
    const member = { roomId, threadId: codex, generation: codexGen };
    assert.deepStrictEqual(yield* store.pendingMembers(), [member]);
    const version = (yield* store.getState(roomId))!.version;
    const claimInput = {
      ...member,
      expectedVersion: version,
      deliveryId: RoomDeliveryId.make("d1"),
      fromSeq: 1,
      throughSeq: posted.message.seq,
      wakeSeqs: [posted.message.seq],
      body: "digest",
      now,
    };
    const claimed = yield* store.claim(claimInput);
    assert.strictEqual(claimed?.status, "claimed");
    assert.isNull(yield* store.claim({ ...claimInput, deliveryId: RoomDeliveryId.make("d2") }));
    assert.deepStrictEqual(yield* store.pendingMembers(), []);

    yield* store.setDeliveryStatus({
      deliveryId: claimed!.id,
      from: ["claimed", "sent"],
      to: "cancelled",
      now,
    });
    assert.deepStrictEqual(yield* store.pendingMembers(), [member]);

    const second = yield* store.claim({ ...claimInput, deliveryId: RoomDeliveryId.make("d3") });
    yield* store.setDeliveryStatus({ deliveryId: second!.id, from: ["claimed"], to: "sent", now });
    yield* store.setDeliveryStatus({ deliveryId: second!.id, from: ["sent"], to: "consumed", now });
    const [wake] = yield* store.memberWakes(member, ["delivered"]);
    assert.strictEqual(wake?.deliveryId, "d3");
    const members = yield* store.listMembers(roomId);
    assert.strictEqual(
      members.find((candidate) => candidate.threadId === codex)?.deliveredSeq,
      posted.message.seq,
    );
    assert.isTrue(yield* store.hasRoomHistory([codex]));
    assert.isFalse(yield* store.hasRoomHistory([claude]));
  }).pipe(Effect.provide(layer)),
);

it.effect("a claim fails once the room changed under it", () =>
  Effect.gen(function* () {
    const { store, codexGen } = yield* setup;
    const posted = yield* store.post(userPost("u1", ["codex"]));
    const version = (yield* store.getState(roomId))!.version;
    yield* store.control({
      roomId,
      operationId: "stop",
      expectedVersion: version,
      action: { type: "stop" },
      now,
    });
    const claimed = yield* store.claim({
      roomId,
      threadId: codex,
      generation: codexGen,
      expectedVersion: version,
      deliveryId: RoomDeliveryId.make("d1"),
      fromSeq: 1,
      throughSeq: posted.message.seq,
      wakeSeqs: [posted.message.seq],
      body: "digest",
      now,
    });
    assert.isNull(claimed);
  }).pipe(Effect.provide(layer)),
);

it.effect("leaving releases a member's wakes and joining again starts a new generation", () =>
  Effect.gen(function* () {
    const { store } = yield* setup;
    const batch = yield* store.post(userPost("u1", ["claude"]));
    yield* store.post(agentPost("a1", claude, "claude", { mentions: ["codex"] }));
    const left = yield* store.leave({ roomId, threadId: codex, now });
    assert.strictEqual(left?.notice?.systemKind, "member-left");
    const released = yield* store.memberWakes({ roomId, threadId: codex, generation: 1 }, [
      "released",
    ]);
    assert.strictEqual(released.length, 1);
    assert.deepStrictEqual((yield* store.getState(roomId))!.batch, {
      seq: batch.message.seq,
      granted: 8,
      used: 0,
    });
    const back = yield* store.join({ roomId, threadId: codex, handle: "gpt", now });
    assert.strictEqual(back?.member.generation, 2);
    assert.strictEqual(back?.member.handle, "codex");
    assert.strictEqual(back?.member.deliveredSeq, back?.member.joinedSeq);
    assert.deepStrictEqual(yield* store.pendingMembers(), [
      { roomId, threadId: claude, generation: 1 },
    ]);
  }).pipe(Effect.provide(layer)),
);

it.effect("a member's notice change leaves the room unread until the user reads it", () =>
  Effect.gen(function* () {
    const { store, claudeGen } = yield* setup;
    // Members joining follows what the user did, so it is not news.
    assert.strictEqual(yield* store.isUnread(roomId), false);

    const asked = yield* store.post(userPost("u1"));
    assert.strictEqual(yield* store.isUnread(roomId), false);
    // Members post for each other, so that is not news either.
    yield* store.post(agentPost("a1", claude, "claude", { kind: "notify" }));
    assert.strictEqual(yield* store.isUnread(roomId), false);
    // The user's first message made the notice's first revision.
    yield* store.setNotice({
      roomId,
      text: "@claude writes, @codex reviews.",
      expectedRevision: 1,
      editor: { type: "agent", threadId: claude, generation: claudeGen, handle: "claude" },
      now,
    });
    const lastSeq = (yield* store.getState(roomId))!.lastSeq;
    assert.strictEqual(yield* store.isUnread(roomId), true);

    // Reading only up to the user's own message leaves the change unread.
    yield* store.markRead({ roomId, throughSeq: asked.message.seq });
    assert.strictEqual(yield* store.isUnread(roomId), true);
    // A read position never passes the last message, and never moves back.
    yield* store.markRead({ roomId, throughSeq: lastSeq + 10 });
    assert.strictEqual((yield* store.getState(roomId))!.readSeq, lastSeq);
    yield* store.markRead({ roomId, throughSeq: 1 });
    assert.strictEqual((yield* store.getState(roomId))!.readSeq, lastSeq);
    assert.strictEqual(yield* store.isUnread(roomId), false);
  }).pipe(Effect.provide(layer)),
);

it.effect("a handle stays with its thread: no other thread takes it, even after it left", () =>
  Effect.gen(function* () {
    const { store } = yield* setup;
    const third = ThreadId.make("thread-third");
    const clash = yield* store.join({ roomId, threadId: third, handle: "claude", now });
    assert.strictEqual(clash?.member.handle, "claude-2");
    yield* store.leave({ roomId, threadId: codex, now });
    const fourth = ThreadId.make("thread-fourth");
    const after = yield* store.join({ roomId, threadId: fourth, handle: "codex", now });
    assert.strictEqual(after?.member.handle, "codex-2");
  }).pipe(Effect.provide(layer)),
);

it.effect("a display name names the member without changing its handle", () =>
  Effect.gen(function* () {
    const { store } = yield* setup;
    assert.isTrue(
      yield* store.setDisplayName({ roomId, threadId: codex, displayName: "Reviewer" }),
    );
    const member = (yield* store.listMembers(roomId)).find((entry) => entry.threadId === codex);
    assert.deepStrictEqual([member?.handle, member?.displayName], ["codex", "Reviewer"]);
    yield* store.leave({ roomId, threadId: codex, now });
    const back = yield* store.join({ roomId, threadId: codex, handle: "codex", now });
    assert.strictEqual(back?.member.displayName, "Reviewer");
    yield* store.setDisplayName({ roomId, threadId: codex, displayName: null });
    assert.strictEqual((yield* store.memberOf(codex))?.displayName, null);
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "the notice changes only from the revision it was read at, and records who changed it",
  () =>
    Effect.gen(function* () {
      const { store, claudeGen } = yield* setup;
      assert.deepStrictEqual(yield* store.getNotice(roomId), {
        text: "",
        revision: 0,
        updatedAt: null,
      });
      const versionBefore = (yield* store.getState(roomId))!.version;
      const set = yield* store.setNotice({
        roomId,
        text: "  @claude writes, @codex reviews.  ",
        expectedRevision: 0,
        editor: { type: "agent", threadId: claude, generation: claudeGen, handle: "claude" },
        now,
      });
      assert.strictEqual(set?.type, "applied");
      if (set?.type !== "applied") return;
      assert.deepStrictEqual(set.notice, {
        text: "@claude writes, @codex reviews.",
        revision: 1,
        updatedAt: now,
      });
      assert.strictEqual(set.message?.systemKind, "notice-changed");
      assert.deepStrictEqual(set.message?.systemArgs, {
        editor: "claude",
        threadId: claude,
        revision: "1",
        text: "@claude writes, @codex reviews.",
      });
      assert.strictEqual((yield* store.getState(roomId))!.version, versionBefore + 1);
      // A member's edit is news to the user; the user's own is not.
      assert.strictEqual(yield* store.isUnread(roomId), true);

      const stale = yield* store.setNotice({
        roomId,
        text: "Something else.",
        expectedRevision: 0,
        editor: { type: "user" },
        now,
      });
      assert.deepStrictEqual(stale, { type: "stale", notice: set.notice });

      // A retry of the edit that made the current revision changes nothing.
      const retry = yield* store.setNotice({
        roomId,
        text: "@claude writes, @codex reviews.",
        expectedRevision: 0,
        editor: { type: "user" },
        now,
      });
      assert.deepStrictEqual(retry, { type: "applied", notice: set.notice, message: null });

      yield* store.markRead({ roomId, throughSeq: (yield* store.getState(roomId))!.lastSeq });
      const cleared = yield* store.setNotice({
        roomId,
        text: "",
        expectedRevision: 1,
        editor: { type: "user" },
        now,
      });
      assert.strictEqual(
        cleared?.type === "applied" ? cleared.message?.text : null,
        "The user cleared the room notice.",
      );
      assert.strictEqual(yield* store.isUnread(roomId), false);

      // The user's first message seeds only a notice that was never set.
      const posted = yield* store.post({ ...userPost("u1"), text: "@codex Ship it." });
      assert.strictEqual(posted.notice, null);
      assert.strictEqual((yield* store.getNotice(roomId))?.revision, 2);
    }).pipe(Effect.provide(layer)),
);

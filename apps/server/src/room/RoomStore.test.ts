import { assert, it } from "@effect/vitest";
import {
  type RoomMentions,
  RoomDeliveryId,
  RoomMessage,
  RoomMessageId,
  RoomState,
  RoomWake,
  TaskGroupId,
  ThreadId,
} from "@t3tools/contracts";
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
  const b = yield* store.join({ roomId, threadId: codex, handle: "claude", now });
  assert.strictEqual(b?.member.handle, "claude-2");
  yield* store.rename({ roomId, threadId: codex, handle: "codex" });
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

it.effect("a user request opens a batch, becomes the goal and wakes every member", () =>
  Effect.gen(function* () {
    const { store } = yield* setup;
    const { message, wakes } = yield* store.post(userPost("u1"));
    const state = (yield* store.getState(roomId))!;
    assert.strictEqual(state.goalSeq, message.seq);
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

it.effect("member wakes spend the batch, hold past it, and continue after resume", () =>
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
  }).pipe(Effect.provide(layer)),
);

it.effect("the user answering a notice in a paused room wakes its author in a new round", () =>
  Effect.gen(function* () {
    const { store } = yield* setup;
    const goal = yield* store.post(userPost("u1", ["claude"]));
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
    assert.strictEqual(state.goalSeq, goal.message.seq);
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
    const back = yield* store.join({ roomId, threadId: codex, handle: "codex", now });
    assert.strictEqual(back?.member.generation, 2);
    assert.strictEqual(back?.member.deliveredSeq, back?.member.joinedSeq);
    assert.deepStrictEqual(yield* store.pendingMembers(), [
      { roomId, threadId: claude, generation: 1 },
    ]);
  }).pipe(Effect.provide(layer)),
);

it.effect("another member's message leaves the room unread until the user reads it", () =>
  Effect.gen(function* () {
    const { store } = yield* setup;
    // Members joining follows what the user did, so it is not news.
    assert.strictEqual(yield* store.isUnread(roomId), false);

    const asked = yield* store.post(userPost("u1"));
    assert.strictEqual(yield* store.isUnread(roomId), false);
    const answered = yield* store.post(agentPost("a1", claude, "claude", { kind: "notify" }));
    assert.strictEqual(yield* store.isUnread(roomId), true);

    // Reading only up to the user's own message leaves the answer unread.
    yield* store.markRead({ roomId, throughSeq: asked.message.seq });
    assert.strictEqual(yield* store.isUnread(roomId), true);
    // A read position never passes the last message, and never moves back.
    yield* store.markRead({ roomId, throughSeq: answered.message.seq + 10 });
    assert.strictEqual((yield* store.getState(roomId))!.readSeq, answered.message.seq);
    yield* store.markRead({ roomId, throughSeq: 1 });
    assert.strictEqual((yield* store.getState(roomId))!.readSeq, answered.message.seq);
    assert.strictEqual(yield* store.isUnread(roomId), false);
  }).pipe(Effect.provide(layer)),
);

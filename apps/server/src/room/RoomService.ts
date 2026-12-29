import { CommandId, type RunId, TaskGroupId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { getProviderAttachmentLimitError } from "@t3tools/contracts/chatAttachment";
import { isDelegatedAppThread, isListedThreadLineage, isProviderNativeSubagentThread, type OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { DEFAULT_PROVIDER_INTERACTION_MODE } from "@t3tools/contracts/providerPolicy";
import { ROOM_MESSAGE_MAX_CHARS, ROOM_NOTICE_MAX_BYTES, ROOM_PAGE_MESSAGES, ROOM_WIRE_TEXT_MAX_BYTES, type RoomControlInput, type RoomDelivery, RoomError, type RoomGetMessageInput, type RoomHistoryInput, type RoomHistoryResult, type RoomId, type RoomIdInput, type RoomMarkReadInput, type RoomMember, type RoomMessage, type RoomMessageId, type RoomNotice, roomNoticeBytes, type RoomPostInput, type RoomPostKind, type RoomPostResult, type RoomSetNoticeInput, type RoomSnapshot, type RoomState, type RoomStreamItem, type RoomSubscribeInput, type RoomUpdateMemberInput, type RoomWake, isRoomError, roomHandleFor, roomLeadingMentions, roomRunOwner } from "@t3tools/contracts/room";
import { routineSpan } from "@t3tools/shared/observability";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import { assertTargetWithinLimits } from "../mcp/threadAccess.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as RoomStore from "./RoomStore.ts";
import * as RoomThreads from "./RoomThreads.ts";
import { rosterLine } from "./roomDigest.ts";
import { checkoutKeyOf, isMemberIdle, rosterEntryOf } from "./roomRuns.ts";
import {
  familyRoomId,
  familyRootId,
  isFamilyChild,
  type ConversationScope,
} from "./threadFamilyRoom.ts";

export interface MemberPostInput {
  readonly threadId: ThreadId;
  readonly scope?: ConversationScope;
  readonly messageId: RoomMessageId;
  /** Asks the members whose `@handle`s it starts with. */
  readonly text: string;
  readonly kind: RoomPostKind;
  readonly replyTo: number | null;
  readonly sourceRunId: RunId | null;
  readonly senderLimits: RoomStore.ModeLimits;
}

export type WakeOutcome =
  | "queued"
  | "waits-until-idle"
  | "held-by-budget"
  | "needs-user"
  | "settled";

export interface MemberPostResult {
  readonly message: RoomMessage;
  readonly woken: ReadonlyArray<{ readonly handle: string; readonly outcome: WakeOutcome }>;
}

export interface MemberReadResult {
  readonly scope: ConversationScope;
  readonly roomTitle: string;
  readonly you: string;
  readonly members: ReadonlyArray<string>;
  readonly notice: RoomNotice;
  readonly messages: ReadonlyArray<RoomMessage>;
  readonly earlierSeq: number | null;
}

const NOT_A_MEMBER = TaskGroupId.make("none");

export class RoomService extends Context.Service<
  RoomService,
  {
    readonly open: (input: RoomIdInput) => Effect.Effect<RoomState, RoomError>;
    /** Room chat is on by default: a group that never had a room opens one while Rooms is on. */
    readonly openForNewGroup: (roomId: RoomId) => Effect.Effect<void>;
    readonly close: (input: RoomIdInput) => Effect.Effect<RoomState, RoomError>;
    readonly post: (input: RoomPostInput) => Effect.Effect<RoomPostResult, RoomError>;
    /** A member's `room_post`: authored by its thread and generation, never by name. */
    readonly postAsMember: (input: MemberPostInput) => Effect.Effect<MemberPostResult, RoomError>;
    /** The user's edit of the room notice. */
    readonly setNotice: (input: RoomSetNoticeInput) => Effect.Effect<RoomNotice, RoomError>;
    /** A member's `room_set_notice`, recorded under its handle. */
    readonly setNoticeAsMember: (input: {
      readonly threadId: ThreadId;
      readonly text: string;
      readonly expectedRevision: number;
    }) => Effect.Effect<RoomNotice, RoomError>;
    /** A member's `room_read`: what it may see, from when it joined. */
    readonly readAsMember: (input: {
      readonly threadId: ThreadId;
      readonly scope?: ConversationScope;
      readonly beforeSeq?: number;
      readonly seq?: number;
      readonly limit?: number;
      readonly query?: string;
    }) => Effect.Effect<MemberReadResult, RoomError>;
    readonly control: (input: RoomControlInput) => Effect.Effect<RoomState, RoomError>;
    readonly updateMember: (
      input: RoomUpdateMemberInput,
    ) => Effect.Effect<{ readonly ok: true }, RoomError>;
    readonly markRead: (
      input: RoomMarkReadInput,
    ) => Effect.Effect<{ readonly ok: true }, RoomError>;
    readonly history: (input: RoomHistoryInput) => Effect.Effect<RoomHistoryResult, RoomError>;
    readonly getMessage: (input: RoomGetMessageInput) => Effect.Effect<RoomMessage, RoomError>;
    readonly subscribe: (input: RoomSubscribeInput) => Stream.Stream<RoomStreamItem, RoomError>;
    readonly memberOf: (threadId: ThreadId) => Effect.Effect<RoomStore.CurrentMember | null>;
    /** Brings a thread's membership in line with its group; runs on every thread event that can change it. */
    readonly reconcileThread: (threadId: ThreadId) => Effect.Effect<void>;
    /** Whether the thread is a member of an open room now, for listing room tools. */
    readonly isMember: (threadId: ThreadId) => boolean;
    /**
     * Like `isMember`, read from the thread as it is now: a join or leave whose signal has not run
     * yet already counts. Every MCP request asks, so it never reads a thread shell.
     */
    readonly checkMember?: (threadId: ThreadId) => Effect.Effect<boolean, RoomError>;
    /** Whether the thread has a parent or task to talk to in its family room, as it is now. */
    readonly checkFamilyMember?: (threadId: ThreadId) => Effect.Effect<boolean, RoomError>;
    /** Whether the thread's history, or that of a thread it was forked from, has room messages. */
    readonly hasRoomHistory: (threadId: ThreadId) => Effect.Effect<boolean>;
    /** For the delivery worker: wait until something may be deliverable. */
    readonly awaitWork: Effect.Effect<void>;
    readonly requestWork: Effect.Effect<void>;
    readonly publish: (roomId: RoomId, items: ReadonlyArray<RoomStreamItem>) => Effect.Effect<void>;
    readonly publishRoom: (
      roomId: RoomId,
      parts: { readonly state?: boolean; readonly members?: boolean },
    ) => Effect.Effect<void>;
    /** Emits whenever some room's members change, so clients can relist room tools. */
    readonly membershipChanges: Stream.Stream<void>;
  }
>()("t3/room/RoomService") {}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Cuts a message for the wire; `room.getMessage` returns the whole of it. */
export function forWire(message: RoomMessage): RoomMessage {
  const bytes = encoder.encode(message.text);
  if (bytes.length <= ROOM_WIRE_TEXT_MAX_BYTES) return message;
  const text = decoder.decode(bytes.slice(0, ROOM_WIRE_TEXT_MAX_BYTES)).replace(/�$/u, "");
  return { ...message, text, truncated: true };
}

/** The text with its leading mentions of invited members under the handles they joined with. */
function renameLeadingMentions(text: string, joined: ReadonlyMap<string, string>): string {
  const { bodyStart } = roomLeadingMentions(text);
  if (bodyStart === 0 || joined.size === 0) return text;
  const head = text
    .slice(0, bodyStart)
    .replace(
      /@([A-Za-z0-9][A-Za-z0-9-]*)(?![A-Za-z0-9-])/gu,
      (mention, handle: string) => `@${joined.get(handle.toLowerCase()) ?? handle}`,
    );
  return head + text.slice(bodyStart);
}

const eligibleRoomOf = (thread: RoomThreads.RoomThreadRecord | null): TaskGroupId | null =>
  thread !== null &&
  thread.deletedAt === null &&
  thread.archivedAt === null &&
  isListedThreadLineage(thread.lineage) &&
  !isDelegatedAppThread(thread) &&
  thread.taskGroupId != null
    ? thread.taskGroupId
    : null;

const make = Effect.gen(function* () {
  const store = yield* RoomStore.RoomStore;
  const threads = yield* RoomThreads.RoomThreads;
  const settings = yield* ServerSettings.ServerSettingsService;
  const events = yield* PubSub.unbounded<{
    readonly roomId: RoomId;
    readonly item: RoomStreamItem;
  }>();
  const work = yield* Queue.sliding<void>(1);
  const members = new Map<ThreadId, RoomId>();
  /** The handle a user's message mentions an invited thread by, until the thread joins. */
  const invitedHandles = new Map<ThreadId, string>();

  const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));
  const unavailable = (roomId: RoomId) => (cause: unknown) =>
    isRoomError(cause) ? cause : new RoomError({ roomId, reason: "unavailable", cause });
  const requestWork = Queue.offer(work, undefined).pipe(Effect.asVoid);

  const publish = (roomId: RoomId, items: ReadonlyArray<RoomStreamItem>) =>
    PubSub.publishAll(
      events,
      items.map((item) => ({ roomId, item })),
    ).pipe(Effect.asVoid);

  const publicMembers = (list: ReadonlyArray<RoomStore.CurrentMember>): ReadonlyArray<RoomMember> =>
    list.map(({ roomId: _roomId, ...member }) => member);

  const publishRoom = Effect.fn("RoomService.publishRoom")(
    function* (roomId: RoomId, parts: { readonly state?: boolean; readonly members?: boolean }) {
      const items: Array<RoomStreamItem> = [];
      if (parts.state === true) {
        const state = yield* store.getState(roomId);
        if (state !== null) items.push({ type: "state", state });
      }
      if (parts.members === true) {
        items.push({ type: "members", members: publicMembers(yield* store.listMembers(roomId)) });
      }
      yield* publish(roomId, items);
    },
    Effect.ignore({ log: true }),
  );

  // The unread state each room's group shell last carried, so the shell is sent only on a change.
  const unreadShown = new Map<RoomId, boolean>();
  const syncUnread = Effect.fn("RoomService.syncUnread")(
    function* (roomId: RoomId) {
      if (familyRootId(roomId) !== null) return;
      const unread = yield* store.isUnread(roomId);
      if (unreadShown.get(roomId) === unread) return;
      unreadShown.set(roomId, unread);
      yield* threads.touchGroup(roomId);
    },
    Effect.ignore({ log: true }),
  );

  const publishMessages = Effect.fn("RoomService.publishMessages")(function* (
    roomId: RoomId,
    messages: ReadonlyArray<RoomMessage>,
  ) {
    yield* publish(
      roomId,
      messages.map((message) => ({ type: "message", message: forWire(message) })),
    );
    if (messages.some((message) => message.author.type !== "user")) yield* syncUnread(roomId);
  });

  const publishWakes = (roomId: RoomId, wakes: ReadonlyArray<RoomWake>) =>
    wakes.length === 0 ? Effect.void : publish(roomId, [{ type: "wakes", wakes }]);

  const publishDeliveries = (roomId: RoomId, deliveries: ReadonlyArray<RoomDelivery>) =>
    deliveries.length === 0 ? Effect.void : publish(roomId, [{ type: "deliveries", deliveries }]);

  const requireState = Effect.fn("RoomService.requireState")(function* (roomId: RoomId) {
    const state = yield* store.getState(roomId).pipe(Effect.mapError(unavailable(roomId)));
    if (state === null) return yield* new RoomError({ roomId, reason: "not-found" });
    return state;
  });

  const settledMembers = Effect.fn("RoomService.settledMembers")(function* (roomId: RoomId) {
    const settled: Array<ThreadId> = [];
    const members = yield* store.listMembers(roomId).pipe(Effect.mapError(unavailable(roomId)));
    for (const member of members) {
      const shell = yield* threads
        .getShell(member.threadId)
        .pipe(Effect.mapError(unavailable(roomId)));
      if (shell?.settledOverride === "settled") settled.push(member.threadId);
    }
    return settled;
  });

  const join = Effect.fn("RoomService.join")(function* (
    roomId: RoomId,
    thread: RoomThreads.RoomThreadRecord,
  ) {
    // A thread whose history holds room messages may not keep a guest link, so it loses it first.
    if (yield* threads.hasGuestShare(thread.id)) {
      yield* threads.closeGuestShare({
        threadId: thread.id,
        commandId: CommandId.make(`room:guest-share-close:${roomId}:${thread.id}:${yield* now}`),
      });
    }
    const joined = yield* store.join({
      roomId,
      threadId: thread.id,
      handle:
        familyRootId(roomId) === thread.id
          ? "main"
          : (invitedHandles.get(thread.id) ??
            roomHandleFor({
              model: thread.modelSelection.model,
              providerInstanceId: thread.providerInstanceId,
            })),
      now: yield* now,
    });
    if (joined === null) return;
    if (familyRootId(roomId) === null) members.set(thread.id, roomId);
    yield* publishMessages(roomId, [joined.notice]);
    yield* publishRoom(roomId, { state: true, members: true });
  });

  const leave = Effect.fn("RoomService.leave")(function* (roomId: RoomId, threadId: ThreadId) {
    const left = yield* store.leave({ roomId, threadId, now: yield* now });
    if (members.get(threadId) === roomId) members.delete(threadId);
    if (left === null) return;
    if (left.notice !== null) yield* publishMessages(roomId, [left.notice]);
    yield* publishRoom(roomId, { state: true, members: true });
    yield* requestWork;
  });

  /** The thread, its parents and the root of its family, or null when it can have no family. */
  const familyChainOf = Effect.fn("RoomService.familyChainOf")(function* (threadId: ThreadId) {
    const chain: Array<RoomThreads.RoomThreadRecord> = [];
    let id: ThreadId | null = threadId;
    while (id !== null && !chain.some((seen) => seen.id === id)) {
      const thread: RoomThreads.RoomThreadRecord | null = yield* threads.getThread(id);
      if (
        thread === null ||
        thread.deletedAt !== null ||
        thread.archivedAt !== null ||
        isProviderNativeSubagentThread(thread)
      )
        return null;
      chain.push(thread);
      if (thread.lineage.relationshipToParent !== "subagent")
        return isListedThreadLineage(thread.lineage) ? { chain, root: thread } : null;
      id = thread.lineage.parentThreadId;
    }
    return null;
  });

  const familyRootOf = (threadId: ThreadId) =>
    familyChainOf(threadId).pipe(Effect.map((family) => family?.root.id ?? null));

  const reconcileFamily = Effect.fn("RoomService.reconcileFamily")(function* (
    roomId: RoomId,
    create: boolean,
  ) {
    // The state first: listing walks the whole family, and most families have no room.
    const existing = yield* store.getState(roomId);
    if (existing === null ? !create : existing.status !== "open") return;
    const ids = yield* threads.listGroupThreadIds(roomId);
    if (existing === null) {
      if (ids.length < 2) return;
      yield* store.open(roomId, yield* now);
    }
    const wanted = new Set(ids);
    const current = yield* store.listMembers(roomId);
    for (const member of current)
      if (!wanted.has(member.threadId)) yield* leave(roomId, member.threadId);
    const joined = new Set(current.map((member) => member.threadId));
    for (const id of ids) {
      if (joined.has(id)) continue;
      const thread = yield* threads.getThread(id);
      if (thread !== null) yield* join(roomId, thread);
    }
  });

  const ensureFamilyMember = Effect.fn("RoomService.ensureFamilyMember")(function* (
    threadId: ThreadId,
  ) {
    const root = yield* familyRootOf(threadId);
    const existing = yield* store.memberOf(threadId, "family");
    const roomId = root === null ? null : familyRoomId(root);
    if (existing !== null && existing.roomId !== roomId) yield* leave(existing.roomId, threadId);
    if (roomId === null) return null;
    yield* reconcileFamily(roomId, true);
    return yield* store.memberOf(threadId, "family");
  });

  /** Brings one thread's membership in line with its group and state. */
  const reconcileMembership = Effect.fn("RoomService.reconcileMembership")(
    function* (threadId: ThreadId) {
      const thread = yield* threads.getThread(threadId);
      const current = yield* store.memberOf(threadId);
      const target = eligibleRoomOf(thread);
      const targetState = target === null ? null : yield* store.getState(target);
      const desired = targetState?.status === "open" ? target : null;
      if (current !== null && current.roomId !== desired) yield* leave(current.roomId, threadId);
      if (desired !== null && thread !== null && current?.roomId !== desired) {
        yield* join(desired, thread);
      }
      const family = yield* store.memberOf(threadId, "family");
      if (family !== null) yield* reconcileFamily(family.roomId, false);
      if (
        family === null &&
        thread?.lineage.relationshipToParent === "subagent" &&
        !isProviderNativeSubagentThread(thread)
      ) {
        const root = yield* familyRootOf(threadId);
        if (root !== null) {
          const roomId = familyRoomId(root);
          yield* reconcileFamily(roomId, false);
          yield* publishRoom(roomId, { members: true });
        }
      }
    },
    Effect.mapError(unavailable(NOT_A_MEMBER)),
  );
  const reconcileThread = Effect.fn("RoomService.reconcileThread")(
    reconcileMembership,
    Effect.catchCause((cause) => Effect.logWarning("room.reconcile-thread.failed", { cause })),
  );

  const reconcileRoom = Effect.fn("RoomService.reconcileRoom")(
    function* (roomId: RoomId) {
      if (familyRootId(roomId) !== null) {
        yield* reconcileFamily(roomId, false);
        return;
      }
      const inGroup = yield* threads.listGroupThreadIds(roomId);
      const current = yield* store.listMembers(roomId);
      const state = yield* store.getState(roomId);
      for (const member of current) {
        if (state?.status === "open") members.set(member.threadId, roomId);
        else members.delete(member.threadId);
      }
      if (state?.status !== "open") return;
      const ids = new Set([...inGroup, ...current.map((member) => member.threadId)]);
      for (const threadId of ids) yield* reconcileThread(threadId);
    },
    Effect.catchCause((cause) => Effect.logWarning("room.reconcile-room.failed", { cause })),
  );

  /** Stops the members' runs that work for this room, and takes back deliveries not yet started. */
  const stopRoomWork = Effect.fn("RoomService.stopRoomWork")(function* (roomId: RoomId) {
    const current = yield* store.listMembers(roomId);
    for (const member of current) {
      const shell = yield* threads.getShell(member.threadId);
      if (shell === null) continue;
      const deliveries = yield* store.listDeliveries({ threadId: member.threadId });
      const runs = yield* threads.getRuns(member.threadId, { latest: 20 });
      const targets = new Set<RunId>();
      if (shell.activeRunId !== null) targets.add(shell.activeRunId);
      for (const run of runs) if (run.status === "queued") targets.add(run.id);
      for (const runId of targets) {
        const owner = roomRunOwner(runs, deliveries, runId);
        if (owner?.roomId !== roomId || owner.generation !== member.generation) continue;
        yield* threads
          .interrupt({
            projectId: shell.projectId,
            threadId: member.threadId,
            runId,
            commandId: CommandId.make(`room:stop:${roomId}:${runId}:${yield* now}`),
          })
          .pipe(Effect.ignore({ log: true }));
      }
    }
    const open = yield* store.listDeliveries({ roomId, statuses: ["claimed"] });
    const cancelled: Array<RoomDelivery> = [];
    for (const delivery of open) {
      const updated = yield* store.setDeliveryStatus({
        deliveryId: delivery.id,
        from: ["claimed"],
        to: "cancelled",
        now: yield* now,
      });
      if (updated !== null) cancelled.push(RoomStore.publicDelivery(updated));
    }
    yield* publishDeliveries(roomId, cancelled);
    yield* requestWork;
  });

  const open = Effect.fn("RoomService.open")(function* ({ roomId }: RoomIdInput) {
    const enabled = (yield* settings.getSettings.pipe(Effect.mapError(unavailable(roomId))))
      .roomsEnabled;
    const existing = yield* store.getState(roomId).pipe(Effect.mapError(unavailable(roomId)));
    if (existing?.status === "open") return existing;
    if (!enabled) return yield* new RoomError({ roomId, reason: "disabled" });
    const group = yield* threads.getGroup(roomId).pipe(Effect.mapError(unavailable(roomId)));
    if (group === null) return yield* new RoomError({ roomId, reason: "not-found" });
    const opened = yield* store.open(roomId, yield* now).pipe(Effect.mapError(unavailable(roomId)));
    if (opened.changed) {
      if (existing !== null) {
        const notice = yield* store
          .appendSystem({
            roomId,
            systemKind: "reopened",
            args: {},
            text: "The user reopened the room.",
            now: yield* now,
          })
          .pipe(Effect.mapError(unavailable(roomId)));
        if (notice !== null) yield* publishMessages(roomId, [notice]);
      }
      yield* reconcileRoom(roomId);
      yield* threads.touchGroup(roomId);
      yield* publishRoom(roomId, { state: true, members: true });
      yield* requestWork;
    }
    return yield* requireState(roomId);
  });

  const openForNewGroup = Effect.fn("RoomService.openForNewGroup")(
    function* (roomId: RoomId) {
      const { roomsEnabled } = yield* settings.getSettings;
      if (!roomsEnabled || (yield* store.getState(roomId)) !== null) return;
      yield* open({ roomId });
    },
    Effect.ignore({ log: true }),
  );

  const close = Effect.fn("RoomService.close")(function* ({ roomId }: RoomIdInput) {
    const state = yield* requireState(roomId);
    if (state.status === "closed") return state;
    yield* stopRoomWork(roomId).pipe(Effect.mapError(unavailable(roomId)));
    yield* store.close(roomId, yield* now).pipe(Effect.mapError(unavailable(roomId)));
    const notice = yield* store
      .appendSystem({
        roomId,
        systemKind: "closed",
        args: {},
        text: "The user closed the room.",
        now: yield* now,
      })
      .pipe(Effect.mapError(unavailable(roomId)));
    if (notice !== null) yield* publishMessages(roomId, [notice]);
    for (const [threadId, room] of members) if (room === roomId) members.delete(threadId);
    yield* threads.touchGroup(roomId);
    yield* publishRoom(roomId, { state: true });
    return yield* requireState(roomId);
  });

  const tooLong = (roomId: RoomId, text: string) =>
    text.length > ROOM_MESSAGE_MAX_CHARS
      ? Effect.fail(
          new RoomError({
            roomId,
            reason: "invalid",
            problem: `A room message holds at most ${ROOM_MESSAGE_MAX_CHARS} characters; this one has ${text.length}.`,
          }),
        )
      : Effect.void;

  const afterPost = Effect.fn("RoomService.afterPost")(function* (
    roomId: RoomId,
    outcome: RoomStore.RoomPostOutcome,
  ) {
    if (outcome.replayed) return;
    yield* publishMessages(roomId, [outcome.message, ...outcome.notices]);
    if (outcome.notice !== null)
      yield* publish(roomId, [{ type: "notice", notice: outcome.notice }]);
    yield* publishWakes(roomId, outcome.wakes);
    yield* publishRoom(roomId, { state: true });
    if (outcome.wakes.some((wake) => wake.status === "reserved")) yield* requestWork;
  });

  /** Invited members work with the room's first member, so they see the files the room talks about. */
  const inviteAnchor = Effect.fn("RoomService.inviteAnchor")(function* (roomId: RoomId) {
    for (const member of yield* store.listMembers(roomId)) {
      const shell = yield* threads.getShell(member.threadId);
      if (shell !== null && shell.deletedAt === null && shell.archivedAt === null) return shell;
    }
    return null;
  });

  /** Starts a thread in the room for each invited model; returns the handle each joined under. */
  const invite = Effect.fn("RoomService.invite")(function* (input: RoomPostInput) {
    const joined = new Map<string, string>();
    const invites = input.invites ?? [];
    if (invites.length === 0) return joined;
    const { roomId } = input;
    const state = yield* requireState(roomId);
    if (state.status !== "open") return yield* new RoomError({ roomId, reason: "closed" });
    const anchor = yield* inviteAnchor(roomId).pipe(Effect.mapError(unavailable(roomId)));
    if (anchor === null) {
      return yield* new RoomError({
        roomId,
        reason: "invalid",
        problem: "A new member works where the room's members do. Add a thread to the room first.",
      });
    }
    for (const entry of invites) {
      invitedHandles.set(entry.threadId, entry.handle);
      yield* threads
        .createThread({
          commandId: CommandId.make(`room:invite:${roomId}:${input.messageId}:${entry.threadId}`),
          threadId: entry.threadId,
          taskGroupId: roomId,
          projectId: anchor.projectId,
          title: entry.title,
          modelSelection: entry.modelSelection,
          runtimeMode: anchor.runtimeMode,
          interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
          branch: anchor.branch,
          worktreePath: anchor.worktreePath,
        })
        .pipe(
          Effect.mapError((cause) =>
            cause.permanent
              ? new RoomError({
                  roomId,
                  reason: "invalid",
                  problem: "That model's provider is off for this project.",
                  cause,
                })
              : unavailable(roomId)(cause),
          ),
          Effect.andThen(reconcileThread(entry.threadId)),
          Effect.ensuring(Effect.sync(() => invitedHandles.delete(entry.threadId))),
        );
      const member = yield* store
        .memberOf(entry.threadId)
        .pipe(Effect.mapError(unavailable(roomId)));
      if (member?.roomId !== roomId) return yield* new RoomError({ roomId, reason: "unavailable" });
      joined.set(entry.handle, member.handle);
    }
    return joined;
  });

  const post = Effect.fn("RoomService.post")(function* (input: RoomPostInput) {
    yield* tooLong(input.roomId, input.text);
    const limitProblem = getProviderAttachmentLimitError(input.attachments ?? []);
    if (limitProblem !== undefined) {
      return yield* new RoomError({
        roomId: input.roomId,
        reason: "invalid",
        problem: limitProblem,
      });
    }
    yield* requireState(input.roomId);
    const attachments = yield* threads.claimAttachments(input.roomId, input.attachments ?? []).pipe(
      Effect.mapError(
        (cause) =>
          new RoomError({
            roomId: input.roomId,
            reason: "invalid",
            problem: "An attached file could not be kept. Attach it again.",
            cause,
          }),
      ),
    );
    const joined = yield* invite(input);
    const text = renameLeadingMentions(input.text, joined);
    const leading = roomLeadingMentions(text).mentions;
    const mentions = leading === "all" ? leading : [...new Set([...leading, ...joined.values()])];
    const outcome = yield* store
      .post({
        roomId: input.roomId,
        messageId: input.messageId,
        author: { type: "user" },
        kind: "request",
        mentions,
        replyTo: input.replyTo ?? null,
        text,
        ...(attachments.length === 0 ? {} : { attachments }),
        settledThreadIds: yield* settledMembers(input.roomId),
        now: yield* now,
      })
      .pipe(Effect.mapError(unavailable(input.roomId)));
    yield* afterPost(input.roomId, outcome);
    return { message: forWire(outcome.message) };
  });

  const requireMember = Effect.fn("RoomService.requireMember")(function* (
    threadId: ThreadId,
    scope?: ConversationScope,
  ) {
    let member =
      scope === "family"
        ? null
        : yield* store.memberOf(threadId).pipe(Effect.mapError(unavailable(NOT_A_MEMBER)));
    if (
      scope !== "family" &&
      (member === null ||
        member.roomId !==
          eligibleRoomOf(
            yield* threads.getThread(threadId).pipe(Effect.mapError(unavailable(NOT_A_MEMBER))),
          ))
    ) {
      yield* reconcileMembership(threadId);
      member = yield* store.memberOf(threadId).pipe(Effect.mapError(unavailable(NOT_A_MEMBER)));
    }
    if (member === null && scope !== "room")
      member = yield* ensureFamilyMember(threadId).pipe(Effect.mapError(unavailable(NOT_A_MEMBER)));
    if (member === null) {
      return yield* new RoomError({ roomId: NOT_A_MEMBER, reason: "not-member" });
    }
    return member;
  });

  // Both checks run on every MCP request, so the local trace file samples them.
  const checkMember = Effect.fn("RoomService.checkMember", { attributes: routineSpan })(
    function* (threadId: ThreadId) {
      const roomId = eligibleRoomOf(yield* threads.getThread(threadId));
      if (roomId === null) return false;
      if ((yield* store.memberOf(threadId))?.roomId === roomId) return true;
      if ((yield* store.getState(roomId))?.status !== "open") return false;
      yield* reconcileMembership(threadId);
      return (yield* store.memberOf(threadId))?.roomId === roomId;
    },
    Effect.mapError(unavailable(NOT_A_MEMBER)),
  );

  const checkFamilyMember = Effect.fn("RoomService.checkFamilyMember", { attributes: routineSpan })(
    function* (threadId: ThreadId) {
      const family = yield* familyChainOf(threadId);
      if (family === null) return false;
      const { chain, root } = family;
      const existing = yield* store.memberOf(threadId, "family");
      if (existing?.roomId === familyRoomId(root.id)) return true;
      // Before the family has a room: a root needs one task, and a task the parents it came from.
      if (chain.length === 1) {
        for (const id of yield* threads.listTaskThreadIds(root.id)) {
          const child = yield* threads.getThread(id);
          if (child !== null && isFamilyChild(root, root.id, child)) return true;
        }
        return false;
      }
      for (const [index, child] of chain.slice(0, -1).entries()) {
        const parentId = chain[index + 1]!.id;
        if (!isFamilyChild(root, parentId, child)) return false;
        if (!(yield* threads.listTaskThreadIds(parentId)).includes(child.id)) return false;
      }
      return true;
    },
    Effect.mapError(unavailable(NOT_A_MEMBER)),
  );

  /** Whether a wake can join the member's running turn: this room's, for this generation, steerable. */
  const joinsRoomTurn = Effect.fn("RoomService.joinsRoomTurn")(
    function* (roomId: RoomId, wake: RoomWake, runId: RunId) {
      const runs = yield* threads.getRuns(wake.threadId, { latest: 20, runIds: [runId] });
      const deliveries = yield* store.listDeliveries({ threadId: wake.threadId });
      const owner = roomRunOwner(runs, deliveries, runId);
      if (owner?.roomId !== roomId || owner.generation !== wake.generation) return false;
      return (yield* threads.steerTarget(wake.threadId, runId))?.steerable === true;
    },
    Effect.orElseSucceed(() => false),
  );

  /**
   * Whether a member writes from a turn of its own thread (one the user or another agent started)
   * rather than one this room started. The user follows that thread, so it leaves the room read.
   */
  const fromOwnThread = Effect.fn("RoomService.fromOwnThread")(
    function* (roomId: RoomId, threadId: ThreadId, runId: RunId | null) {
      if (runId === null) return false;
      const runs = yield* threads.getRuns(threadId, { latest: 20, runIds: [runId] });
      const deliveries = yield* store.listDeliveries({ threadId });
      return roomRunOwner(runs, deliveries, runId)?.roomId !== roomId;
    },
    Effect.orElseSucceed(() => false),
  );

  const postAsMember = Effect.fn("RoomService.postAsMember")(function* (input: MemberPostInput) {
    const member = yield* requireMember(input.threadId, input.scope);
    yield* tooLong(member.roomId, input.text);
    const shell = yield* threads
      .getShell(input.threadId)
      .pipe(Effect.mapError(unavailable(member.roomId)));
    const outcome = yield* store
      .post({
        roomId: member.roomId,
        messageId: input.messageId,
        author: {
          type: "agent",
          threadId: input.threadId,
          generation: member.generation,
          handle: member.handle,
          model: shell?.modelSelection.model ?? null,
          sourceRunId: input.sourceRunId,
          senderLimits: input.senderLimits,
          fromOwnThread: yield* fromOwnThread(member.roomId, input.threadId, input.sourceRunId),
        },
        kind: input.kind,
        mentions: roomLeadingMentions(input.text).mentions,
        replyTo: input.replyTo,
        text: input.text,
        settledThreadIds: yield* settledMembers(member.roomId),
        now: yield* now,
      })
      .pipe(Effect.mapError(unavailable(member.roomId)));
    yield* afterPost(member.roomId, outcome);
    const roster = yield* store
      .listMembers(member.roomId)
      .pipe(Effect.mapError(unavailable(member.roomId)));
    const woken = yield* Effect.forEach(outcome.wakes, (wake) =>
      Effect.gen(function* () {
        const target = roster.find((candidate) => candidate.threadId === wake.threadId);
        const handle = target?.handle ?? "member";
        const targetShell = yield* threads
          .getShell(wake.threadId)
          .pipe(Effect.orElseSucceed(() => null));
        if (targetShell?.settledOverride === "settled") {
          return { handle, outcome: "settled" as const };
        }
        if (wake.status === "held") return { handle, outcome: "held-by-budget" as const };
        if (targetShell === null) return { handle, outcome: "waits-until-idle" as const };
        const allowed = yield* assertTargetWithinLimits(input.senderLimits, targetShell).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
        if (!allowed) return { handle, outcome: "needs-user" as const };
        const now =
          targetShell.activeRunId === null
            ? targetShell.status !== "queued"
            : yield* joinsRoomTurn(member.roomId, wake, targetShell.activeRunId);
        return { handle, outcome: now ? ("queued" as const) : ("waits-until-idle" as const) };
      }),
    );
    return { message: outcome.message, woken };
  });

  const readAsMember = Effect.fn("RoomService.readAsMember")(function* (input: {
    readonly threadId: ThreadId;
    readonly scope?: ConversationScope;
    readonly beforeSeq?: number;
    readonly seq?: number;
    readonly limit?: number;
    readonly query?: string;
  }) {
    const member = yield* requireMember(input.threadId, input.scope);
    const roomId = member.roomId;
    const group = yield* threads.getGroup(roomId).pipe(Effect.orElseSucceed(() => null));
    const roomTitle = group?.title ?? "Room";
    const scope: ConversationScope = familyRootId(roomId) === null ? "room" : "family";
    const you = `@${member.handle}`;
    const roster = yield* store.listMembers(roomId).pipe(Effect.mapError(unavailable(roomId)));
    const shellOf = (threadId: ThreadId) =>
      threads.getShell(threadId).pipe(Effect.orElseSucceed(() => null));
    const yourShell = yield* shellOf(input.threadId);
    const reader = {
      threadId: input.threadId,
      checkout: yourShell === null ? null : checkoutKeyOf(yourShell),
    };
    const members: Array<string> = [];
    for (const entry of roster) {
      const entryShell =
        entry.threadId === input.threadId ? yourShell : yield* shellOf(entry.threadId);
      if (
        entry.threadId !== input.threadId &&
        entryShell !== null &&
        entryShell.settledOverride === "settled" &&
        isMemberIdle(entryShell)
      ) {
        continue;
      }
      members.push(
        entryShell === null
          ? `@${entry.handle}`
          : rosterLine(rosterEntryOf(entry, entryShell, reader)),
      );
    }
    const notice = yield* requireNotice(roomId);
    if (input.seq !== undefined) {
      const message =
        input.seq > member.joinedSeq
          ? yield* store.getMessage(roomId, input.seq).pipe(Effect.mapError(unavailable(roomId)))
          : null;
      if (message === null) {
        return yield* new RoomError({
          roomId,
          reason: "invalid",
          problem: `#${input.seq} is not a message you can read in this room.`,
        });
      }
      return { scope, roomTitle, you, members, notice, messages: [message], earlierSeq: null };
    }
    const limit = Math.min(input.limit ?? 20, ROOM_PAGE_MESSAGES);
    const terms = input.query?.split(/\s+/u).filter((term) => term.length > 0) ?? [];
    if (terms.length > 0) {
      const hits = yield* store
        .searchMessages({
          roomId,
          terms,
          afterSeq: member.joinedSeq,
          ...(input.beforeSeq === undefined ? {} : { beforeSeq: input.beforeSeq }),
          limit,
        })
        .pipe(Effect.mapError(unavailable(roomId)));
      const earlierSeq = hits.length === limit ? (hits[0]?.seq ?? null) : null;
      return { scope, roomTitle, you, members, notice, messages: hits.toReversed(), earlierSeq };
    }
    const page = yield* store
      .listMessages({
        roomId,
        ...(input.beforeSeq === undefined ? {} : { beforeSeq: input.beforeSeq }),
        limit,
      })
      .pipe(Effect.mapError(unavailable(roomId)));
    const visible = page.filter((message) => message.seq > member.joinedSeq);
    const oldest = visible[0]?.seq;
    const earlierSeq =
      oldest !== undefined && visible.length === page.length && oldest - 1 > member.joinedSeq
        ? oldest
        : null;
    return { scope, roomTitle, you, members, notice, messages: visible.toReversed(), earlierSeq };
  });

  const control = Effect.fn("RoomService.control")(function* (input: RoomControlInput) {
    const { roomId } = input;
    const state = yield* requireState(roomId);
    if (state.status !== "open") return yield* new RoomError({ roomId, reason: "closed" });
    const outcome = yield* store
      .control({ ...input, now: yield* now })
      .pipe(Effect.mapError(unavailable(roomId)));
    if (outcome === null) return yield* new RoomError({ roomId, reason: "not-found" });
    if (outcome.type === "stale") return yield* new RoomError({ roomId, reason: "stale" });
    if (outcome.type === "replayed") return outcome.state;
    if (outcome.notice !== null) yield* publishMessages(roomId, [outcome.notice]);
    if (input.action.type === "stop") {
      yield* stopRoomWork(roomId).pipe(Effect.mapError(unavailable(roomId)));
    }
    const wakes = yield* store
      .listWakes({ roomId, openOnly: true })
      .pipe(Effect.mapError(unavailable(roomId)));
    yield* publishWakes(roomId, wakes.map(RoomStore.publicWake));
    yield* publishRoom(roomId, { state: true });
    yield* requestWork;
    return yield* requireState(roomId);
  });

  const updateMember = Effect.fn("RoomService.updateMember")(function* (
    input: RoomUpdateMemberInput,
  ) {
    const { roomId, threadId } = input;
    const state = yield* requireState(roomId);
    if (state.status !== "open") return yield* new RoomError({ roomId, reason: "closed" });
    const fail = (reason: "not-member" | "invalid", problem?: string) =>
      new RoomError({ roomId, reason, ...(problem === undefined ? {} : { problem }) });
    const at = yield* now;
    switch (input.action.type) {
      case "rename": {
        const renamed = yield* store
          .setDisplayName({ roomId, threadId, displayName: input.action.displayName })
          .pipe(Effect.mapError(unavailable(roomId)));
        if (!renamed) return yield* fail("not-member");
        yield* publishRoom(roomId, { members: true });
        break;
      }
      case "mute":
      case "unmute": {
        const changed = yield* store
          .setMuted({ roomId, threadId, mutedAt: input.action.type === "mute" ? at : null })
          .pipe(Effect.mapError(unavailable(roomId)));
        if (!changed) return yield* fail("not-member");
        yield* publishRoom(roomId, { members: true });
        break;
      }
      case "wake-blocked":
      case "wake-again": {
        const wake = yield* store
          .rewake({
            roomId,
            threadId,
            seq: input.action.seq,
            from: input.action.type === "wake-blocked" ? ["blocked"] : ["delivered", "released"],
            reason: input.action.type === "wake-blocked" ? "woken-by-user" : "woken-again",
            now: at,
          })
          .pipe(Effect.mapError(unavailable(roomId)));
        if (wake === null) {
          return yield* fail("invalid", "That member has nothing to wake for this message.");
        }
        yield* publishWakes(roomId, [RoomStore.publicWake(wake)]);
        yield* requestWork;
        break;
      }
    }
    return { ok: true } as const;
  });

  const requireNotice = Effect.fn("RoomService.requireNotice")(function* (roomId: RoomId) {
    const notice = yield* store.getNotice(roomId).pipe(Effect.mapError(unavailable(roomId)));
    if (notice === null) return yield* new RoomError({ roomId, reason: "not-found" });
    return notice;
  });

  const applyNotice = Effect.fn("RoomService.applyNotice")(function* (input: {
    readonly roomId: RoomId;
    readonly text: string;
    readonly expectedRevision: number;
    readonly editor: RoomStore.RoomNoticeEditor;
  }) {
    const { roomId } = input;
    const bytes = roomNoticeBytes(input.text);
    if (bytes > ROOM_NOTICE_MAX_BYTES) {
      return yield* new RoomError({
        roomId,
        reason: "invalid",
        problem: `The room notice holds at most ${ROOM_NOTICE_MAX_BYTES} bytes of UTF-8 (about 2,600 CJK characters); this one has ${bytes}. Keep it a compact index: move details into notes in the task group's shared folder and link them.`,
      });
    }
    const outcome = yield* store
      .setNotice({ ...input, now: yield* now })
      .pipe(Effect.mapError(unavailable(roomId)));
    if (outcome === null) return yield* new RoomError({ roomId, reason: "not-found" });
    if (outcome.type === "stale") {
      return yield* new RoomError({
        roomId,
        reason: "invalid",
        problem: `The notice changed after revision ${input.expectedRevision}; it is at revision ${outcome.notice.revision} now. Read it again and edit that.`,
      });
    }
    if (outcome.message !== null) {
      yield* publishMessages(roomId, [outcome.message]);
      yield* publish(roomId, [{ type: "notice", notice: outcome.notice }]);
      yield* publishRoom(roomId, { state: true });
      yield* requestWork;
    }
    return outcome.notice;
  });

  const setNotice = Effect.fn("RoomService.setNotice")(function* (input: RoomSetNoticeInput) {
    return yield* applyNotice({ ...input, editor: { type: "user" } });
  });

  const setNoticeAsMember = Effect.fn("RoomService.setNoticeAsMember")(function* (input: {
    readonly threadId: ThreadId;
    readonly text: string;
    readonly expectedRevision: number;
  }) {
    const member = yield* requireMember(input.threadId, "room");
    const shell = yield* threads.getShell(input.threadId).pipe(Effect.orElseSucceed(() => null));
    return yield* applyNotice({
      roomId: member.roomId,
      text: input.text,
      expectedRevision: input.expectedRevision,
      editor: {
        type: "agent",
        threadId: input.threadId,
        generation: member.generation,
        handle: member.handle,
        fromOwnThread: yield* fromOwnThread(
          member.roomId,
          input.threadId,
          shell?.activeRunId ?? null,
        ),
      },
    });
  });

  const markRead = Effect.fn("RoomService.markRead")(function* (input: RoomMarkReadInput) {
    const state = yield* requireState(input.roomId);
    if (input.throughSeq > state.readSeq) {
      yield* store.markRead(input).pipe(Effect.mapError(unavailable(input.roomId)));
      yield* publishRoom(input.roomId, { state: true });
      yield* syncUnread(input.roomId);
    }
    return { ok: true } as const;
  });

  const deliveriesOf = Effect.fn("RoomService.deliveriesOf")(function* (
    roomId: RoomId,
    wakes: ReadonlyArray<RoomWake>,
  ) {
    const ids = [
      ...new Set(wakes.flatMap((wake) => (wake.deliveryId === null ? [] : [wake.deliveryId]))),
    ];
    const pointed = yield* store.listDeliveries({ roomId, ids });
    const unfinished = yield* store.listDeliveries({
      roomId,
      statuses: ["claimed", "sent", "consumed"],
    });
    const byId = new Map([...pointed, ...unfinished].map((delivery) => [delivery.id, delivery]));
    return [...byId.values()].map(RoomStore.publicDelivery);
  });

  const snapshot = Effect.fn("RoomService.snapshot")(function* (
    roomId: RoomId,
    afterSeq: number | undefined,
  ) {
    const state = yield* requireState(roomId);
    const caughtUp =
      afterSeq !== undefined &&
      afterSeq <= state.lastSeq &&
      state.lastSeq - afterSeq <= ROOM_PAGE_MESSAGES;
    const messages = yield* store
      .listMessages({
        roomId,
        ...(caughtUp ? { afterSeq } : {}),
        limit: ROOM_PAGE_MESSAGES,
      })
      .pipe(Effect.mapError(unavailable(roomId)));
    const fromSeq = messages[0]?.seq ?? state.lastSeq + 1;
    const wakes = [
      ...(yield* store.listWakes({ roomId, fromSeq }).pipe(Effect.mapError(unavailable(roomId)))),
      ...(yield* store
        .listWakes({ roomId, throughSeq: fromSeq - 1, openOnly: true })
        .pipe(Effect.mapError(unavailable(roomId)))),
    ].map(RoomStore.publicWake);
    return {
      state,
      notice: yield* requireNotice(roomId),
      members: publicMembers(
        yield* store.listMembers(roomId).pipe(Effect.mapError(unavailable(roomId))),
      ),
      wakes,
      deliveries: yield* deliveriesOf(roomId, wakes).pipe(Effect.mapError(unavailable(roomId))),
      messages: messages.map(forWire),
      hasEarlier: (messages[0]?.seq ?? 1) > 1,
    } satisfies RoomSnapshot;
  });

  const history = Effect.fn("RoomService.history")(function* (input: RoomHistoryInput) {
    const { roomId } = input;
    yield* requireState(roomId);
    const messages = yield* store
      .listMessages({
        roomId,
        beforeSeq: input.beforeSeq,
        limit: Math.min(input.limit ?? ROOM_PAGE_MESSAGES, ROOM_PAGE_MESSAGES),
      })
      .pipe(Effect.mapError(unavailable(roomId)));
    const first = messages[0]?.seq;
    const wakes =
      first === undefined
        ? []
        : (yield* store
            .listWakes({ roomId, fromSeq: first, throughSeq: input.beforeSeq - 1 })
            .pipe(Effect.mapError(unavailable(roomId)))).map(RoomStore.publicWake);
    return {
      messages: messages.map(forWire),
      wakes,
      deliveries: yield* deliveriesOf(roomId, wakes).pipe(Effect.mapError(unavailable(roomId))),
      hasEarlier: (first ?? 1) > 1,
    };
  });

  const getMessage = Effect.fn("RoomService.getMessage")(function* (input: RoomGetMessageInput) {
    const message = yield* store
      .getMessage(input.roomId, input.seq)
      .pipe(Effect.mapError(unavailable(input.roomId)));
    if (message === null) {
      return yield* new RoomError({
        roomId: input.roomId,
        reason: "invalid",
        problem: `There is no message #${input.seq} in this room.`,
      });
    }
    return message;
  });

  const subscribe = (input: RoomSubscribeInput): Stream.Stream<RoomStreamItem, RoomError> =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe first, so nothing published while the snapshot is read goes missing.
        const subscription = yield* PubSub.subscribe(events);
        const initial = yield* snapshot(input.roomId, input.afterSeq);
        const live = Stream.fromSubscription(subscription).pipe(
          Stream.filter(
            (event) =>
              event.roomId === input.roomId &&
              (event.item.type !== "message" || event.item.message.seq > initial.state.lastSeq),
          ),
          Stream.map((event) => event.item),
        );
        return Stream.concat(Stream.make({ type: "snapshot" as const, snapshot: initial }), live);
      }),
    );

  const hasRoomHistory = Effect.fn("RoomService.hasRoomHistory")(
    function* (threadId: ThreadId) {
      const lineage: Array<ThreadId> = [];
      let next: ThreadId | null = threadId;
      for (let depth = 0; next !== null && depth < 16; depth++) {
        lineage.push(next);
        const shell: OrchestrationV2ThreadShell | null = yield* threads.getShell(next);
        next = shell?.forkedFrom?.type === "run" ? shell.forkedFrom.threadId : null;
      }
      if (
        (yield* store.memberOf(threadId)) !== null ||
        (yield* store.memberOf(threadId, "family")) !== null
      )
        return true;
      return yield* store.hasRoomHistory(lineage);
    },
    // Unsure is a yes: a guest link must not carry room messages.
    Effect.orElseSucceed(() => true),
  );

  // Startup reconciliation and membership follow-up run once the server is active.
  yield* forkParked(
    Effect.gen(function* () {
      const states = yield* store.listStates().pipe(Effect.orElseSucceed(() => []));
      for (const state of states) yield* reconcileRoom(state.roomId);
      yield* requestWork;
    }),
  );
  yield* forkParked(
    Stream.runForEach(threads.signals, (signal) => {
      if (signal.type === "membership") return reconcileThread(signal.threadId);
      if (signal.type !== "user-message") return requestWork;
      return Effect.gen(function* () {
        for (const scope of ["room", "family"] as const) {
          const member = yield* store.memberOf(signal.threadId, scope);
          if (member === null) continue;
          const refilled = yield* store.replenishBudget({
            roomId: member.roomId,
            messageId: signal.messageId,
            now: yield* now,
          });
          if (refilled) yield* publishRoom(member.roomId, { state: true });
        }
        yield* requestWork;
      }).pipe(Effect.ignore({ log: true }));
    }),
  );

  return RoomService.of({
    open,
    openForNewGroup,
    close,
    post,
    postAsMember,
    setNotice,
    setNoticeAsMember,
    readAsMember,
    control,
    updateMember,
    markRead,
    history,
    getMessage,
    subscribe,
    memberOf: Effect.fn("RoomService.memberOf")(function* (threadId) {
      return yield* store.memberOf(threadId).pipe(Effect.orElseSucceed(() => null));
    }),
    reconcileThread,
    isMember: (threadId) => members.has(threadId),
    checkMember,
    checkFamilyMember,
    hasRoomHistory,
    awaitWork: Queue.take(work),
    requestWork,
    publish,
    publishRoom,
    membershipChanges: Stream.fromPubSub(events).pipe(
      Stream.filter((event) => event.item.type === "members"),
      Stream.debounce("200 millis"),
      Stream.as(undefined),
    ),
  });
});

export const layer = Layer.effect(RoomService, make);

import { RunId, TaskGroupId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ChatAttachment as ChatAttachmentSchema, type ChatAttachment } from "@t3tools/contracts/chatAttachment";
import { type ProviderInteractionMode, ProviderInteractionMode as ProviderInteractionModeSchema, RuntimeMode as RuntimeModeSchema, type RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { ROOM_DEFAULT_BUDGET_PER_BATCH, type RoomAuthor, type RoomControlAction, type RoomDelivery, RoomDeliveryId, type RoomDeliveryMode, type RoomDeliveryStatus, RoomError, type RoomId, isRoomError, RoomMentions as RoomMentionsSchema, type RoomMember, type RoomMentions, type RoomMessage, RoomMessageId, type RoomMessageKind, type RoomNotice, type RoomPauseReason, type RoomPostKind, type RoomState, type RoomSystemKind, type RoomWake, type RoomWakeStatus, freeRoomHandle, roomDeliveryMessageId, roomNoticeSeed } from "@t3tools/contracts/room";
import { familyRootId, type ConversationScope } from "./threadFamilyRoom.ts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { routineSpan } from "@t3tools/shared/observability";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { assignWakeBudget, postBatchSeq, wakeRecipients, type WakeMember } from "./roomWake.ts";

const MentionsJson = Schema.fromJsonString(RoomMentionsSchema);
const encodeMentions = Schema.encodeSync(MentionsJson);
const decodeMentions = Schema.decodeUnknownOption(MentionsJson);
const SystemArgsJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String));
const encodeSystemArgs = Schema.encodeSync(SystemArgsJson);
const decodeSystemArgs = Schema.decodeUnknownOption(SystemArgsJson);
const AttachmentsJson = Schema.fromJsonString(Schema.Array(ChatAttachmentSchema));
const encodeAttachments = Schema.encodeSync(AttachmentsJson);
const decodeAttachments = Schema.decodeUnknownOption(AttachmentsJson);
const attachmentsOf = (json: string | null): ReadonlyArray<ChatAttachment> =>
  json === null ? [] : Option.getOrElse(decodeAttachments(json), () => []);
const LimitsJson = Schema.fromJsonString(
  Schema.Struct({ runtimeMode: RuntimeModeSchema, interactionMode: ProviderInteractionModeSchema }),
);
const encodeLimits = Schema.encodeSync(LimitsJson);
const decodeLimits = Schema.decodeUnknownOption(LimitsJson);

export class RoomStoreError extends Schema.TaggedError<RoomStoreError>()("RoomStoreError", {
  operation: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Room store operation '${this.operation}' failed.`;
  }
}

export interface ModeLimits {
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
}

export type RoomPostAuthor =
  | { readonly type: "user" }
  | {
      readonly type: "agent";
      readonly threadId: ThreadId;
      readonly generation: number;
      readonly handle: string;
      readonly model: string | null;
      readonly sourceRunId: RunId | null;
      /** The sender's modes when it posted; a wake may not lift a member above them. */
      readonly senderLimits: ModeLimits;
      /** Posted from a turn of its own thread, not one the room started. */
      readonly fromOwnThread?: boolean;
    };

export interface RoomPostRecord {
  readonly roomId: RoomId;
  readonly messageId: RoomMessageId;
  readonly author: RoomPostAuthor;
  /** A member's choice; ignored for the user, whose posts are requests. */
  readonly kind: RoomPostKind;
  readonly mentions: RoomMentions;
  readonly replyTo: number | null;
  readonly text: string;
  /** Already claimed for the room; only the user attaches files. */
  readonly attachments?: ReadonlyArray<ChatAttachment>;
  /** Members whose thread is settled, which broadcasts and members' notifies pass by. */
  readonly settledThreadIds?: ReadonlyArray<ThreadId>;
  readonly now: string;
}

export interface RoomPostOutcome {
  readonly message: RoomMessage;
  readonly wakes: ReadonlyArray<RoomWake>;
  /** System messages the post caused, such as hitting the budget. */
  readonly notices: ReadonlyArray<RoomMessage>;
  /** The room notice, when the post started it: the user's first message seeds an empty one. */
  readonly notice: RoomNotice | null;
  readonly replayed: boolean;
}

/** Who edits the room notice: the user, or a member, by its thread and generation. */
export type RoomNoticeEditor =
  | { readonly type: "user" }
  | {
      readonly type: "agent";
      readonly threadId: ThreadId;
      readonly generation: number;
      readonly handle: string;
      /** Edited from a turn of its own thread, not one the room started. */
      readonly fromOwnThread?: boolean;
    };

export type NoticeOutcome =
  | { readonly type: "applied"; readonly notice: RoomNotice; readonly message: RoomMessage | null }
  | { readonly type: "stale"; readonly notice: RoomNotice };

export interface CurrentMember extends RoomMember {
  readonly roomId: RoomId;
}

export interface PendingMember {
  readonly roomId: RoomId;
  readonly threadId: ThreadId;
  readonly generation: number;
}

export interface StoredWake extends RoomWake {
  readonly roomId: RoomId;
  readonly senderLimits: ModeLimits | null;
}

export interface StoredDelivery extends RoomDelivery {
  readonly roomId: RoomId;
  readonly body: string;
  /** Sent with the digest: the files of the user's messages that woke the member. */
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly roomVersion: number;
}

export interface ClaimInput {
  readonly roomId: RoomId;
  readonly threadId: ThreadId;
  readonly generation: number;
  readonly expectedVersion: number;
  readonly deliveryId: RoomDeliveryId;
  readonly fromSeq: number;
  readonly throughSeq: number;
  readonly wakeSeqs: ReadonlyArray<number>;
  readonly body: string;
  /** Set to steer into this run instead of starting one. */
  readonly steerRunId?: RunId;
  readonly attachments?: ReadonlyArray<ChatAttachment>;
  readonly now: string;
}

export type ControlOutcome =
  | { readonly type: "applied"; readonly state: RoomState; readonly notice: RoomMessage | null }
  | { readonly type: "replayed"; readonly state: RoomState }
  | { readonly type: "stale"; readonly state: RoomState };

interface StateRow {
  readonly task_group_id: string;
  readonly status: "open" | "closed";
  readonly version: number;
  readonly last_operation_id: string | null;
  readonly last_seq: number;
  readonly paused_at: string | null;
  readonly pause_reason: RoomPauseReason | null;
  readonly notice: string;
  readonly notice_revision: number;
  readonly notice_updated_at: string | null;
  readonly budget_per_batch: number;
  readonly read_seq: number;
  readonly activity_seq: number;
  readonly batch_seq: number | null;
  readonly granted: number | null;
  readonly used: number | null;
}

interface MessageRow {
  readonly message_id: string;
  readonly task_group_id: string;
  readonly seq: number;
  readonly author_kind: RoomAuthor["type"];
  readonly author_thread_id: string | null;
  readonly author_generation: number | null;
  readonly author_handle: string | null;
  readonly author_model: string | null;
  readonly source_run_id: string | null;
  readonly kind: RoomMessageKind;
  readonly reply_to_seq: number | null;
  readonly mentions_json: string;
  readonly batch_seq: number | null;
  readonly text: string;
  readonly system_kind: RoomSystemKind | null;
  readonly system_args_json: string | null;
  readonly attachments_json: string | null;
  readonly request_hash: string;
  readonly created_at: string;
}

interface MemberRow {
  readonly task_group_id: string;
  readonly thread_id: string;
  readonly generation: number;
  readonly handle: string;
  readonly display_name: string | null;
  readonly joined_seq: number;
  readonly delivered_seq: number;
  readonly muted_at: string | null;
  readonly joined_at: string;
}

interface WakeRow {
  readonly task_group_id: string;
  readonly seq: number;
  readonly thread_id: string;
  readonly generation: number;
  readonly batch_seq: number | null;
  readonly sender_limits_json: string | null;
  readonly status: RoomWakeStatus;
  readonly delivery_id: string | null;
  readonly reason: string | null;
}

interface DeliveryRow {
  readonly delivery_id: string;
  readonly task_group_id: string;
  readonly thread_id: string;
  readonly generation: number;
  readonly from_seq: number;
  readonly through_seq: number;
  readonly body: string;
  readonly status: RoomDeliveryStatus;
  readonly mode: RoomDeliveryMode;
  readonly target_run_id: string | null;
  readonly attachments_json: string | null;
  readonly room_version: number;
  readonly created_at: string;
  readonly updated_at: string;
}

const toState = (row: StateRow): RoomState => ({
  roomId: TaskGroupId.make(row.task_group_id),
  status: row.status,
  version: row.version,
  lastSeq: row.last_seq,
  pausedAt: row.paused_at,
  pauseReason: row.pause_reason,
  budgetPerBatch: row.budget_per_batch,
  readSeq: row.read_seq,
  batch:
    row.batch_seq === null
      ? null
      : { seq: row.batch_seq, granted: row.granted ?? 0, used: row.used ?? 0 },
});

const toNotice = (row: StateRow): RoomNotice => ({
  text: row.notice,
  revision: row.notice_revision,
  updatedAt: row.notice_updated_at,
});

const parseMentions = (json: string): RoomMentions =>
  Option.getOrElse(decodeMentions(json), (): RoomMentions => []);

const toMessage = (row: MessageRow): RoomMessage => {
  const author: RoomAuthor =
    row.author_kind === "agent" && row.author_thread_id !== null
      ? {
          type: "agent",
          threadId: ThreadId.make(row.author_thread_id),
          generation: row.author_generation ?? 1,
          handle: row.author_handle ?? "member",
          model: row.author_model,
        }
      : row.author_kind === "system"
        ? { type: "system" }
        : { type: "user" };
  return {
    id: RoomMessageId.make(row.message_id),
    roomId: TaskGroupId.make(row.task_group_id),
    seq: row.seq,
    author,
    kind: row.kind,
    replyTo: row.reply_to_seq,
    mentions: parseMentions(row.mentions_json),
    text: row.text,
    sourceRunId: row.source_run_id === null ? null : RunId.make(row.source_run_id),
    batchSeq: row.batch_seq,
    ...(row.system_kind === null ? {} : { systemKind: row.system_kind }),
    ...(row.system_args_json === null
      ? {}
      : { systemArgs: Option.getOrElse(decodeSystemArgs(row.system_args_json), () => ({})) }),
    ...(row.attachments_json === null ? {} : { attachments: attachmentsOf(row.attachments_json) }),
    createdAt: row.created_at,
  };
};

const toMember = (row: MemberRow): CurrentMember => ({
  roomId: TaskGroupId.make(row.task_group_id),
  threadId: ThreadId.make(row.thread_id),
  generation: row.generation,
  handle: row.handle,
  displayName: row.display_name,
  mutedAt: row.muted_at,
  joinedSeq: row.joined_seq,
  deliveredSeq: row.delivered_seq,
  joinedAt: row.joined_at,
});

const toWake = (row: WakeRow): StoredWake => ({
  roomId: TaskGroupId.make(row.task_group_id),
  seq: row.seq,
  threadId: ThreadId.make(row.thread_id),
  generation: row.generation,
  status: row.status,
  reason: row.reason,
  deliveryId: row.delivery_id === null ? null : RoomDeliveryId.make(row.delivery_id),
  batchSeq: row.batch_seq,
  senderLimits:
    row.sender_limits_json === null ? null : Option.getOrNull(decodeLimits(row.sender_limits_json)),
});

export const publicWake = ({
  roomId: _roomId,
  senderLimits: _limits,
  ...wake
}: StoredWake): RoomWake => wake;

const toDelivery = (row: DeliveryRow): StoredDelivery => {
  const id = RoomDeliveryId.make(row.delivery_id);
  return {
    id,
    roomId: TaskGroupId.make(row.task_group_id),
    threadId: ThreadId.make(row.thread_id),
    generation: row.generation,
    status: row.status,
    mode: row.mode,
    targetRunId: row.target_run_id === null ? null : RunId.make(row.target_run_id),
    messageId: roomDeliveryMessageId(id),
    fromSeq: row.from_seq,
    throughSeq: row.through_seq,
    body: row.body,
    attachments: attachmentsOf(row.attachments_json),
    roomVersion: row.room_version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
};

export const publicDelivery = ({
  roomId: _roomId,
  body: _body,
  attachments: _attachments,
  roomVersion: _version,
  ...delivery
}: StoredDelivery): RoomDelivery => delivery;

/**
 * Messages that make the room unread: a member's change to the notice, and what waits for the user.
 * What members post is for each other. The rest (joins, pauses, closing, the user's own edits, a
 * notice changed from a member's own thread, which the user follows there) follow what the user did.
 */
const needsReading = (input: {
  readonly systemKind: RoomSystemKind | null;
  readonly systemArgs: Readonly<Record<string, string>> | null;
  readonly fromOwnThread?: boolean | undefined;
}) =>
  input.systemKind === "budget-reached" ||
  input.systemKind === "wake-blocked" ||
  (input.fromOwnThread !== true &&
    input.systemKind === "notice-changed" &&
    input.systemArgs?.editor !== "user");

/** What a retry must repeat; the text is compared on its own. */
const postKey = (record: RoomPostRecord) =>
  [
    record.author.type,
    record.author.type === "agent" ? record.author.threadId : "",
    record.kind,
    record.replyTo ?? "",
    encodeMentions(record.mentions),
    // Left out without attachments, so earlier messages keep their keys.
    ...((record.attachments?.length ?? 0) === 0
      ? []
      : [record.attachments!.map((attachment) => attachment.id).join(",")]),
  ].join("|");

export class RoomStore extends Context.Service<
  RoomStore,
  {
    readonly getState: (roomId: RoomId) => Effect.Effect<RoomState | null, RoomStoreError>;
    readonly getNotice: (roomId: RoomId) => Effect.Effect<RoomNotice | null, RoomStoreError>;
    /** Replaces the notice when it is still at `expectedRevision`, and records who changed it. */
    readonly setNotice: (input: {
      readonly roomId: RoomId;
      readonly text: string;
      readonly expectedRevision: number;
      readonly editor: RoomNoticeEditor;
      readonly now: string;
    }) => Effect.Effect<NoticeOutcome | null, RoomError | RoomStoreError>;
    readonly listStates: () => Effect.Effect<ReadonlyArray<RoomState>, RoomStoreError>;
    /** Turns room chat on, or back on for a closed room; `changed` is false when it was on. */
    readonly open: (
      roomId: RoomId,
      now: string,
    ) => Effect.Effect<{ readonly state: RoomState; readonly changed: boolean }, RoomStoreError>;
    readonly close: (
      roomId: RoomId,
      now: string,
    ) => Effect.Effect<RoomState | null, RoomStoreError>;
    readonly control: (input: {
      readonly roomId: RoomId;
      readonly operationId: string;
      readonly expectedVersion: number;
      readonly action: RoomControlAction;
      readonly now: string;
    }) => Effect.Effect<ControlOutcome | null, RoomStoreError>;
    /**
     * Refills the wake budget after a message the user sent in a member's own thread, and lets go
     * of wakes that waited for it. False when there was nothing to do.
     */
    readonly replenishBudget: (input: {
      readonly roomId: RoomId;
      readonly messageId: string;
      readonly now: string;
    }) => Effect.Effect<boolean, RoomStoreError>;
    /** Writes the message, works out whom it wakes, and spends budget, in one transaction. */
    readonly post: (
      record: RoomPostRecord,
    ) => Effect.Effect<RoomPostOutcome, RoomError | RoomStoreError>;
    readonly appendSystem: (input: {
      readonly roomId: RoomId;
      readonly systemKind: RoomSystemKind;
      readonly args: Readonly<Record<string, string>>;
      readonly text: string;
      readonly now: string;
    }) => Effect.Effect<RoomMessage | null, RoomStoreError>;
    readonly listMessages: (input: {
      readonly roomId: RoomId;
      readonly afterSeq?: number;
      readonly beforeSeq?: number;
      readonly limit: number;
    }) => Effect.Effect<ReadonlyArray<RoomMessage>, RoomStoreError>;
    /** The newest messages after `afterSeq` whose text holds every term (ASCII case folded). */
    readonly searchMessages: (input: {
      readonly roomId: RoomId;
      readonly terms: ReadonlyArray<string>;
      readonly afterSeq: number;
      readonly beforeSeq?: number;
      readonly limit: number;
    }) => Effect.Effect<ReadonlyArray<RoomMessage>, RoomStoreError>;
    readonly getMessage: (
      roomId: RoomId,
      seq: number,
    ) => Effect.Effect<RoomMessage | null, RoomStoreError>;
    readonly getMessages: (
      roomId: RoomId,
      seqs: ReadonlyArray<number>,
    ) => Effect.Effect<ReadonlyArray<RoomMessage>, RoomStoreError>;
    readonly listMembers: (
      roomId: RoomId,
    ) => Effect.Effect<ReadonlyArray<CurrentMember>, RoomStoreError>;
    /** The open room this thread is a member of now. */
    readonly memberOf: (
      threadId: ThreadId,
      scope?: ConversationScope,
    ) => Effect.Effect<CurrentMember | null, RoomStoreError>;
    readonly join: (input: {
      readonly roomId: RoomId;
      readonly threadId: ThreadId;
      readonly handle: string;
      readonly now: string;
    }) => Effect.Effect<
      { readonly member: CurrentMember; readonly notice: RoomMessage } | null,
      RoomStoreError
    >;
    /** Ends the thread's membership; its pending wakes are released and its open deliveries returned. */
    readonly leave: (input: {
      readonly roomId: RoomId;
      readonly threadId: ThreadId;
      readonly now: string;
    }) => Effect.Effect<
      {
        readonly member: CurrentMember;
        readonly notice: RoomMessage | null;
        readonly openDeliveries: ReadonlyArray<StoredDelivery>;
      } | null,
      RoomStoreError
    >;
    readonly setDisplayName: (input: {
      readonly roomId: RoomId;
      readonly threadId: ThreadId;
      readonly displayName: string | null;
    }) => Effect.Effect<boolean, RoomStoreError>;
    readonly setMuted: (input: {
      readonly roomId: RoomId;
      readonly threadId: ThreadId;
      readonly mutedAt: string | null;
    }) => Effect.Effect<boolean, RoomStoreError>;
    /** Puts a member's wake for `seq` back in the queue with the user's authority. */
    readonly rewake: (input: {
      readonly roomId: RoomId;
      readonly threadId: ThreadId;
      readonly seq: number;
      readonly from: ReadonlyArray<RoomWakeStatus>;
      readonly reason: string;
      readonly now: string;
    }) => Effect.Effect<StoredWake | null, RoomStoreError>;
    /**
     * Wakes a member once more for another member's request its finished turn left unanswered.
     * Only once per wake, only while the room runs, and only from the request's own budget.
     */
    readonly remind: (input: {
      readonly roomId: RoomId;
      readonly seq: number;
      readonly threadId: ThreadId;
      readonly generation: number;
      readonly now: string;
    }) => Effect.Effect<StoredWake | null, RoomStoreError>;
    readonly setWakeStatus: (input: {
      readonly roomId: RoomId;
      readonly seq: number;
      readonly threadId: ThreadId;
      readonly generation: number;
      readonly status: RoomWakeStatus;
      readonly reason: string | null;
      readonly now: string;
    }) => Effect.Effect<StoredWake | null, RoomStoreError>;
    readonly listWakes: (input: {
      readonly roomId: RoomId;
      readonly fromSeq?: number;
      readonly throughSeq?: number;
      readonly openOnly?: boolean;
    }) => Effect.Effect<ReadonlyArray<StoredWake>, RoomStoreError>;
    readonly memberWakes: (
      member: PendingMember,
      statuses: ReadonlyArray<RoomWakeStatus>,
    ) => Effect.Effect<ReadonlyArray<StoredWake>, RoomStoreError>;
    /** Member generations with wakes waiting for a delivery, in rooms that are open and running. */
    readonly pendingMembers: () => Effect.Effect<ReadonlyArray<PendingMember>, RoomStoreError>;
    readonly claim: (input: ClaimInput) => Effect.Effect<StoredDelivery | null, RoomStoreError>;
    readonly setDeliveryStatus: (input: {
      readonly deliveryId: RoomDeliveryId;
      readonly from: ReadonlyArray<RoomDeliveryStatus>;
      readonly to: RoomDeliveryStatus;
      readonly now: string;
    }) => Effect.Effect<StoredDelivery | null, RoomStoreError>;
    readonly getDelivery: (
      deliveryId: RoomDeliveryId,
    ) => Effect.Effect<StoredDelivery | null, RoomStoreError>;
    readonly listDeliveries: (input: {
      readonly roomId?: RoomId;
      readonly threadId?: ThreadId;
      readonly ids?: ReadonlyArray<RoomDeliveryId>;
      readonly statuses?: ReadonlyArray<RoomDeliveryStatus>;
    }) => Effect.Effect<ReadonlyArray<StoredDelivery>, RoomStoreError>;
    /** Whether someone other than the user posted after the user's read position. */
    readonly isUnread: (roomId: RoomId) => Effect.Effect<boolean, RoomStoreError>;
    /** Moves the user's read position forward, never past the last message. */
    readonly markRead: (input: {
      readonly roomId: RoomId;
      readonly throughSeq: number;
    }) => Effect.Effect<void, RoomStoreError>;
    /** Whether any of these threads ever had a room delivery sent into it. */
    readonly hasRoomHistory: (
      threadIds: ReadonlyArray<ThreadId>,
    ) => Effect.Effect<boolean, RoomStoreError>;
  }
>()("t3/room/RoomStore") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const mapError = (operation: string) =>
    Effect.mapError((cause: unknown) =>
      isRoomError(cause) ? cause : new RoomStoreError({ operation, cause }),
    );
  const storeError = (operation: string) =>
    Effect.mapError((cause: unknown) => new RoomStoreError({ operation, cause }));

  const readStateRow = (roomId: string) =>
    sql<StateRow>`
      SELECT s.task_group_id, s.status, s.version, s.last_operation_id, s.last_seq, s.paused_at,
        s.pause_reason, s.notice, s.notice_revision, s.notice_updated_at, s.budget_per_batch,
        s.read_seq, s.activity_seq, b.batch_seq, b.granted, b.used
      FROM fork_room_state s
      LEFT JOIN fork_room_batches b ON b.task_group_id = s.task_group_id
        AND b.batch_seq = (
          SELECT MAX(batch_seq) FROM fork_room_batches WHERE task_group_id = s.task_group_id
        )
      WHERE s.task_group_id = ${roomId}
    `.pipe(Effect.map((rows) => rows[0] ?? null));

  const bumpVersion = (roomId: string, now: string) =>
    sql`UPDATE fork_room_state SET version = version + 1, updated_at = ${now} WHERE task_group_id = ${roomId}`;

  const getState = Effect.fn("RoomStore.getState")(function* (roomId: RoomId) {
    const row = yield* readStateRow(roomId).pipe(NodeSqliteClient.readOnly);
    return row === null ? null : toState(row);
  }, storeError("getState"));

  const getNotice = Effect.fn("RoomStore.getNotice")(function* (roomId: RoomId) {
    const row = yield* readStateRow(roomId).pipe(NodeSqliteClient.readOnly);
    return row === null ? null : toNotice(row);
  }, storeError("getNotice"));

  const listStates = Effect.fn("RoomStore.listStates")(function* () {
    const ids = yield* sql<{ readonly task_group_id: string }>`
      SELECT task_group_id FROM fork_room_state ORDER BY task_group_id
    `.pipe(NodeSqliteClient.readOnly);
    const states: Array<RoomState> = [];
    for (const { task_group_id } of ids) {
      const row = yield* readStateRow(task_group_id).pipe(NodeSqliteClient.readOnly);
      if (row !== null) states.push(toState(row));
    }
    return states;
  }, storeError("listStates"));

  /** Inserts a message at the next seq; call inside a transaction. */
  const insertMessage = Effect.fnUntraced(function* (input: {
    readonly roomId: string;
    /** Null names it by its seq, as system messages are. */
    readonly messageId: string | null;
    readonly author: RoomPostAuthor | { readonly type: "system" };
    readonly kind: RoomMessageKind;
    readonly mentions: RoomMentions;
    readonly replyTo: number | null;
    readonly batchSeq: number | null;
    readonly text: string;
    readonly systemKind: RoomSystemKind | null;
    readonly systemArgs: Readonly<Record<string, string>> | null;
    readonly attachments?: ReadonlyArray<ChatAttachment>;
    readonly fromOwnThread?: boolean | undefined;
    readonly requestHash: string;
    readonly now: string;
  }) {
    const seq = (yield* sql<{ readonly seq: number }>`
      UPDATE fork_room_state
      SET last_seq = last_seq + 1,
        activity_seq = ${needsReading(input) ? sql`last_seq + 1` : sql`activity_seq`},
        updated_at = ${input.now}
      WHERE task_group_id = ${input.roomId}
      RETURNING last_seq AS seq
    `)[0]!.seq;
    const agent = input.author.type === "agent" ? input.author : null;
    const messageId = input.messageId ?? `room:${input.roomId}:${seq}`;
    yield* sql`
      INSERT INTO fork_room_messages (
        message_id, task_group_id, seq, author_kind, author_thread_id, author_generation,
        author_handle, author_model, source_run_id, kind, reply_to_seq, mentions_json, batch_seq,
        text, system_kind, system_args_json, attachments_json, request_hash, created_at
      ) VALUES (
        ${messageId}, ${input.roomId}, ${seq}, ${input.author.type},
        ${agent?.threadId ?? null}, ${agent?.generation ?? null}, ${agent?.handle ?? null},
        ${agent?.model ?? null}, ${agent?.sourceRunId ?? null}, ${input.kind}, ${input.replyTo},
        ${encodeMentions(input.mentions)}, ${input.batchSeq}, ${input.text}, ${input.systemKind},
        ${input.systemArgs === null ? null : encodeSystemArgs(input.systemArgs)},
        ${
          input.attachments === undefined || input.attachments.length === 0
            ? null
            : encodeAttachments(input.attachments)
        },
        ${input.requestHash}, ${input.now}
      )
    `;
    const rows = yield* sql<MessageRow>`
      SELECT * FROM fork_room_messages WHERE task_group_id = ${input.roomId} AND seq = ${seq}
    `;
    return toMessage(rows[0]!);
  });

  const insertSystem = (input: {
    readonly roomId: string;
    readonly systemKind: RoomSystemKind;
    readonly args: Readonly<Record<string, string>>;
    readonly text: string;
    readonly fromOwnThread?: boolean | undefined;
    readonly now: string;
  }) =>
    insertMessage({
      roomId: input.roomId,
      messageId: null,
      author: { type: "system" },
      kind: "system",
      mentions: [],
      replyTo: null,
      batchSeq: null,
      text: input.text,
      systemKind: input.systemKind,
      systemArgs: input.args,
      fromOwnThread: input.fromOwnThread,
      requestHash: "system",
      now: input.now,
    });

  const currentMembers = (roomId: string) =>
    sql<MemberRow>`
      SELECT task_group_id, thread_id, generation, handle, display_name, joined_seq, delivered_seq,
        muted_at, joined_at
      FROM fork_room_members
      WHERE task_group_id = ${roomId} AND left_at IS NULL
      ORDER BY joined_at, thread_id
    `.pipe(Effect.map((rows) => rows.map(toMember)));

  const open = Effect.fn("RoomStore.open")(function* (roomId: RoomId, now: string) {
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const existing = yield* readStateRow(roomId);
        if (existing === null) {
          yield* sql`
            INSERT INTO fork_room_state (
              task_group_id, status, version, last_seq, budget_per_batch, created_at, updated_at
            ) VALUES (${roomId}, 'open', 1, 0, ${ROOM_DEFAULT_BUDGET_PER_BATCH}, ${now}, ${now})
          `;
          yield* sql`
            INSERT INTO fork_room_batches (task_group_id, batch_seq, granted, used)
            VALUES (${roomId}, 0, ${ROOM_DEFAULT_BUDGET_PER_BATCH}, 0)
          `;
        } else if (existing.status === "closed") {
          yield* sql`
            UPDATE fork_room_state
            SET status = 'open', version = version + 1, paused_at = NULL, pause_reason = NULL,
              updated_at = ${now}
            WHERE task_group_id = ${roomId}
          `;
        } else {
          return { state: toState(existing), changed: false };
        }
        const row = yield* readStateRow(roomId);
        return { state: toState(row!), changed: true };
      }),
    );
  }, storeError("open"));

  const close = Effect.fn("RoomStore.close")(function* (roomId: RoomId, now: string) {
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const existing = yield* readStateRow(roomId);
        if (existing === null) return null;
        if (existing.status === "open") {
          yield* sql`
            UPDATE fork_room_state
            SET status = 'closed', version = version + 1, paused_at = NULL, pause_reason = NULL,
              updated_at = ${now}
            WHERE task_group_id = ${roomId}
          `;
        }
        return toState((yield* readStateRow(roomId))!);
      }),
    );
  }, storeError("close"));

  /** Lets held wakes go, oldest first, while the batch has budget left. */
  const releaseHeld = Effect.fnUntraced(function* (roomId: string, batchSeq: number, now: string) {
    const [batch] = yield* sql<{ readonly granted: number; readonly used: number }>`
      SELECT granted, used FROM fork_room_batches
      WHERE task_group_id = ${roomId} AND batch_seq = ${batchSeq}
    `;
    if (batch === undefined) return [];
    let used = batch.used;
    const held = yield* sql<WakeRow>`
      SELECT * FROM fork_room_wakes
      WHERE task_group_id = ${roomId} AND status = 'held'
      ORDER BY seq, thread_id
    `;
    const released: Array<WakeRow> = [];
    for (const wake of held) {
      if (used >= batch.granted) break;
      used++;
      yield* sql`
        UPDATE fork_room_wakes SET status = 'reserved', batch_seq = ${batchSeq}, reason = NULL,
          updated_at = ${now}
        WHERE task_group_id = ${roomId} AND seq = ${wake.seq} AND thread_id = ${wake.thread_id}
          AND generation = ${wake.generation}
      `;
      released.push(wake);
    }
    yield* sql`
      UPDATE fork_room_batches SET used = ${used}
      WHERE task_group_id = ${roomId} AND batch_seq = ${batchSeq}
    `;
    return released;
  });

  const replenishBudget = Effect.fn("RoomStore.replenishBudget")(function* (input: {
    readonly roomId: RoomId;
    readonly messageId: string;
    readonly now: string;
  }) {
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const { roomId, now } = input;
        const state = yield* readStateRow(roomId);
        const operationId = `user-message:${input.messageId}`;
        if (
          state === null ||
          state.status !== "open" ||
          state.last_operation_id === operationId ||
          state.pause_reason === "user" ||
          state.batch_seq === null ||
          (state.pause_reason === null &&
            (state.granted ?? 0) >= (state.used ?? 0) + state.budget_per_batch)
        )
          return false;
        yield* sql`UPDATE fork_room_batches SET granted = MAX(granted, used + ${state.budget_per_batch}) WHERE task_group_id = ${roomId} AND batch_seq = ${state.batch_seq}`;
        yield* releaseHeld(roomId, state.batch_seq, now);
        yield* sql`UPDATE fork_room_state SET paused_at = NULL, pause_reason = NULL, version = version + 1, last_operation_id = ${operationId}, updated_at = ${now} WHERE task_group_id = ${roomId}`;
        return true;
      }),
    );
  }, storeError("replenishBudget"));

  const control = Effect.fn("RoomStore.control")(function* (input: {
    readonly roomId: RoomId;
    readonly operationId: string;
    readonly expectedVersion: number;
    readonly action: RoomControlAction;
    readonly now: string;
  }) {
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const before = yield* readStateRow(input.roomId);
        if (before === null) return null;
        if (before.last_operation_id === input.operationId) {
          return { type: "replayed", state: toState(before) } satisfies ControlOutcome;
        }
        if (before.version !== input.expectedVersion) {
          return { type: "stale", state: toState(before) } satisfies ControlOutcome;
        }
        const { now, roomId } = input;
        let notice: RoomMessage | null = null;
        switch (input.action.type) {
          case "pause":
          case "stop":
            yield* sql`
              UPDATE fork_room_state
              SET paused_at = COALESCE(paused_at, ${now}), pause_reason = 'user'
              WHERE task_group_id = ${roomId}
            `;
            notice = yield* insertSystem({
              roomId,
              systemKind: input.action.type === "stop" ? "stopped" : "paused",
              args: {},
              text:
                input.action.type === "stop"
                  ? "The user stopped the room's work."
                  : "The user paused the room.",
              now,
            });
            break;
          case "resume": {
            if (before.pause_reason === "budget" && before.batch_seq !== null) {
              yield* sql`
                UPDATE fork_room_batches SET granted = granted + ${before.budget_per_batch}
                WHERE task_group_id = ${roomId} AND batch_seq = ${before.batch_seq}
              `;
              yield* releaseHeld(roomId, before.batch_seq, now);
            }
            yield* sql`
              UPDATE fork_room_state SET paused_at = NULL, pause_reason = NULL
              WHERE task_group_id = ${roomId}
            `;
            notice = yield* insertSystem({
              roomId,
              systemKind: "resumed",
              args: {},
              text: "The user resumed the room.",
              now,
            });
            break;
          }
          case "set-budget":
            yield* sql`
              UPDATE fork_room_state SET budget_per_batch = ${input.action.budgetPerBatch}
              WHERE task_group_id = ${roomId}
            `;
            break;
        }
        yield* sql`
          UPDATE fork_room_state
          SET version = version + 1, last_operation_id = ${input.operationId}, updated_at = ${now}
          WHERE task_group_id = ${roomId}
        `;
        return {
          type: "applied",
          state: toState((yield* readStateRow(roomId))!),
          notice,
        } satisfies ControlOutcome;
      }),
    );
  }, storeError("control"));

  const readWakesOfMessage = (roomId: string, seq: number) =>
    sql<WakeRow>`
      SELECT * FROM fork_room_wakes WHERE task_group_id = ${roomId} AND seq = ${seq}
      ORDER BY thread_id
    `.pipe(Effect.map((rows) => rows.map((row) => publicWake(toWake(row)))));

  const post = Effect.fn("RoomStore.post")(function* (posted: RoomPostRecord) {
    // The user's posts have no kind of their own; they are stored as requests.
    const record: RoomPostRecord =
      posted.author.type === "user" ? { ...posted, kind: "request" } : posted;
    const requestHash = postKey(record);
    const invalid = (problem: string) =>
      new RoomError({ roomId: record.roomId, reason: "invalid", problem });
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const existing = yield* sql<MessageRow>`
          SELECT * FROM fork_room_messages WHERE message_id = ${record.messageId}
        `;
        if (existing[0] !== undefined) {
          if (
            existing[0].request_hash !== requestHash ||
            existing[0].text !== record.text ||
            existing[0].task_group_id !== record.roomId
          ) {
            return yield* new RoomError({ roomId: record.roomId, reason: "conflict" });
          }
          return {
            message: toMessage(existing[0]),
            wakes: yield* readWakesOfMessage(record.roomId, existing[0].seq),
            notices: [],
            notice: null,
            replayed: true,
          } satisfies RoomPostOutcome;
        }
        const state = yield* readStateRow(record.roomId);
        if (state === null) {
          return yield* new RoomError({ roomId: record.roomId, reason: "not-found" });
        }
        if (state.status !== "open") {
          return yield* new RoomError({ roomId: record.roomId, reason: "closed" });
        }
        const members = yield* currentMembers(record.roomId);
        const { author } = record;
        if (
          author.type === "agent" &&
          !members.some(
            (member) =>
              member.threadId === author.threadId && member.generation === author.generation,
          )
        ) {
          return yield* new RoomError({ roomId: record.roomId, reason: "not-member" });
        }
        const replyRow =
          record.replyTo === null
            ? null
            : ((yield* sql<MessageRow>`
                SELECT * FROM fork_room_messages
                WHERE task_group_id = ${record.roomId} AND seq = ${record.replyTo}
              `)[0] ?? null);
        if (record.replyTo !== null && replyRow === null) {
          return yield* invalid(`There is no message #${record.replyTo} in this room.`);
        }
        const wakeMembers: Array<WakeMember> = members.map((member) => ({
          threadId: member.threadId,
          generation: member.generation,
          handle: member.handle,
          muted: member.mutedAt !== null,
          settled: record.settledThreadIds?.includes(member.threadId) ?? false,
        }));
        const wakeAuthor =
          author.type === "agent"
            ? ({ type: "agent", threadId: author.threadId } as const)
            : ({ type: "user" } as const);
        const replyTo =
          replyRow === null
            ? null
            : {
                seq: replyRow.seq,
                kind: replyRow.kind,
                authorThreadId:
                  replyRow.author_kind === "agent" && replyRow.author_thread_id !== null
                    ? ThreadId.make(replyRow.author_thread_id)
                    : null,
                batchSeq: replyRow.batch_seq,
              };
        const recipients = wakeRecipients(
          { author: wakeAuthor, kind: record.kind, mentions: record.mentions, replyTo },
          wakeMembers,
        );
        if (recipients.type === "invalid") return yield* invalid(recipients.problem);

        // Writers hold the database, so the next seq is the state's last one plus one.
        // Every user post asks for work, so it starts a new round of member wakes.
        const opensBatch = author.type === "user";
        const batchSeq = opensBatch
          ? state.last_seq + 1
          : postBatchSeq({ author: wakeAuthor, replyTo }, state.batch_seq ?? 0);
        const message = yield* insertMessage({
          roomId: record.roomId,
          messageId: record.messageId,
          author,
          kind: record.kind,
          mentions: record.mentions,
          replyTo: record.replyTo,
          batchSeq,
          text: record.text,
          systemKind: null,
          systemArgs: null,
          ...(record.attachments === undefined ? {} : { attachments: record.attachments }),
          fromOwnThread: author.type === "agent" ? author.fromOwnThread : undefined,
          requestHash,
          now: record.now,
        });
        if (opensBatch) {
          yield* sql`
            INSERT INTO fork_room_batches (task_group_id, batch_seq, granted, used)
            VALUES (${record.roomId}, ${batchSeq}, ${state.budget_per_batch}, 0)
          `;
          yield* releaseHeld(record.roomId, batchSeq, record.now);
          if (state.paused_at !== null) {
            yield* sql`
              UPDATE fork_room_state SET paused_at = NULL, pause_reason = NULL
              WHERE task_group_id = ${record.roomId}
            `;
            yield* bumpVersion(record.roomId, record.now);
          }
        }
        let notice: RoomNotice | null = null;
        if (author.type === "user" && state.notice_revision === 0) {
          const seed = roomNoticeSeed(record.text);
          if (seed.length > 0) {
            yield* sql`
              UPDATE fork_room_state
              SET notice = ${seed}, notice_revision = 1, notice_updated_at = ${record.now}
              WHERE task_group_id = ${record.roomId}
            `;
            notice = { text: seed, revision: 1, updatedAt: record.now };
          }
        }

        const [batch] = yield* sql<{ readonly granted: number; readonly used: number }>`
          SELECT granted, used FROM fork_room_batches
          WHERE task_group_id = ${record.roomId} AND batch_seq = ${batchSeq}
        `;
        const budget = assignWakeBudget(author.type, recipients.recipients.length, {
          granted: batch?.granted ?? 0,
          used: batch?.used ?? 0,
        });
        if (batch !== undefined && budget.used !== batch.used) {
          yield* sql`
            UPDATE fork_room_batches SET used = ${budget.used}
            WHERE task_group_id = ${record.roomId} AND batch_seq = ${batchSeq}
          `;
        }
        const senderLimits = author.type === "agent" ? encodeLimits(author.senderLimits) : null;
        for (const [index, recipient] of recipients.recipients.entries()) {
          const status = budget.statuses[index]!;
          yield* sql`
            INSERT INTO fork_room_wakes (
              task_group_id, seq, thread_id, generation, batch_seq, sender_limits_json, status,
              delivery_id, reason, updated_at
            ) VALUES (
              ${record.roomId}, ${message.seq}, ${recipient.threadId}, ${recipient.generation},
              ${batchSeq}, ${senderLimits}, ${status}, NULL,
              ${status === "held" ? "budget" : null}, ${record.now}
            )
          `;
        }
        const notices: Array<RoomMessage> = [];
        const overBudget = budget.statuses.includes("held");
        if (overBudget && state.pause_reason !== "budget") {
          yield* sql`
            UPDATE fork_room_state SET paused_at = ${record.now}, pause_reason = 'budget'
            WHERE task_group_id = ${record.roomId}
          `;
          yield* bumpVersion(record.roomId, record.now);
          notices.push(
            yield* insertSystem({
              roomId: record.roomId,
              systemKind: "budget-reached",
              args: { used: String(batch?.granted ?? 0) },
              text: `Members woke each other ${batch?.granted ?? 0} times since your last message. Continue?`,
              now: record.now,
            }),
          );
        }
        const rows = yield* sql<MessageRow>`
          SELECT * FROM fork_room_messages WHERE message_id = ${record.messageId}
        `;
        return {
          message: toMessage(rows[0]!),
          wakes: yield* readWakesOfMessage(record.roomId, message.seq),
          notices,
          notice,
          replayed: false,
        } satisfies RoomPostOutcome;
      }),
    );
  }, mapError("post"));

  const setNotice = Effect.fn("RoomStore.setNotice")(function* (input: {
    readonly roomId: RoomId;
    readonly text: string;
    readonly expectedRevision: number;
    readonly editor: RoomNoticeEditor;
    readonly now: string;
  }) {
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const state = yield* readStateRow(input.roomId);
        if (state === null) return null;
        if (state.status !== "open") {
          return yield* new RoomError({ roomId: input.roomId, reason: "closed" });
        }
        const text = input.text.trim();
        // A retry of the edit that made this revision changes nothing more.
        if (text === state.notice) {
          return {
            type: "applied",
            notice: toNotice(state),
            message: null,
          } satisfies NoticeOutcome;
        }
        if (state.notice_revision !== input.expectedRevision) {
          return { type: "stale", notice: toNotice(state) } satisfies NoticeOutcome;
        }
        const { editor } = input;
        if (
          editor.type === "agent" &&
          (yield* sql`
            SELECT 1 FROM fork_room_members
            WHERE task_group_id = ${input.roomId} AND thread_id = ${editor.threadId}
              AND generation = ${editor.generation} AND left_at IS NULL
          `).length === 0
        ) {
          return yield* new RoomError({ roomId: input.roomId, reason: "not-member" });
        }
        const revision = state.notice_revision + 1;
        yield* sql`
          UPDATE fork_room_state
          SET notice = ${text}, notice_revision = ${revision}, notice_updated_at = ${input.now}
          WHERE task_group_id = ${input.roomId}
        `;
        // A delivery claimed against the old version would carry the old notice.
        yield* bumpVersion(input.roomId, input.now);
        const who = editor.type === "user" ? "The user" : `@${editor.handle}`;
        const message = yield* insertSystem({
          roomId: input.roomId,
          systemKind: "notice-changed",
          args: {
            editor: editor.type === "user" ? "user" : editor.handle,
            ...(editor.type === "agent" ? { threadId: editor.threadId } : {}),
            revision: String(revision),
            text,
          },
          text:
            text.length === 0
              ? `${who} cleared the room notice.`
              : `${who} updated the room notice.`,
          fromOwnThread: editor.type === "agent" ? editor.fromOwnThread : undefined,
          now: input.now,
        });
        return {
          type: "applied",
          notice: { text, revision, updatedAt: input.now },
          message,
        } satisfies NoticeOutcome;
      }),
    );
  }, mapError("setNotice"));

  const appendSystem = Effect.fn("RoomStore.appendSystem")(function* (input: {
    readonly roomId: RoomId;
    readonly systemKind: RoomSystemKind;
    readonly args: Readonly<Record<string, string>>;
    readonly text: string;
    readonly now: string;
  }) {
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        if ((yield* readStateRow(input.roomId)) === null) return null;
        return yield* insertSystem(input);
      }),
    );
  }, storeError("appendSystem"));

  const listMessages = Effect.fn("RoomStore.listMessages")(function* (input: {
    readonly roomId: RoomId;
    readonly afterSeq?: number;
    readonly beforeSeq?: number;
    readonly limit: number;
  }) {
    const rows =
      input.afterSeq !== undefined
        ? yield* sql<MessageRow>`
            SELECT * FROM fork_room_messages
            WHERE task_group_id = ${input.roomId} AND seq > ${input.afterSeq}
              ${input.beforeSeq === undefined ? sql`` : sql`AND seq < ${input.beforeSeq}`}
            ORDER BY seq ASC LIMIT ${input.limit}
          `.pipe(NodeSqliteClient.readOnly)
        : (yield* sql<MessageRow>`
            SELECT * FROM fork_room_messages
            WHERE task_group_id = ${input.roomId}
              ${input.beforeSeq === undefined ? sql`` : sql`AND seq < ${input.beforeSeq}`}
            ORDER BY seq DESC LIMIT ${input.limit}
          `.pipe(NodeSqliteClient.readOnly)).toReversed();
    return rows.map(toMessage);
  }, storeError("listMessages"));

  const searchMessages = Effect.fn("RoomStore.searchMessages")(function* (input: {
    readonly roomId: RoomId;
    readonly terms: ReadonlyArray<string>;
    readonly afterSeq: number;
    readonly beforeSeq?: number;
    readonly limit: number;
  }) {
    const rows = yield* sql<MessageRow>`
      SELECT * FROM fork_room_messages
      WHERE ${sql.and([
        sql`task_group_id = ${input.roomId}`,
        sql`seq > ${input.afterSeq}`,
        ...(input.beforeSeq === undefined ? [] : [sql`seq < ${input.beforeSeq}`]),
        ...input.terms.map((term) => sql`instr(lower(text), lower(${term})) > 0`),
      ])}
      ORDER BY seq DESC LIMIT ${input.limit}
    `.pipe(NodeSqliteClient.readOnly);
    return rows.toReversed().map(toMessage);
  }, storeError("searchMessages"));

  const getMessage = Effect.fn("RoomStore.getMessage")(function* (roomId: RoomId, seq: number) {
    const rows = yield* sql<MessageRow>`
      SELECT * FROM fork_room_messages WHERE task_group_id = ${roomId} AND seq = ${seq}
    `.pipe(NodeSqliteClient.readOnly);
    return rows[0] === undefined ? null : toMessage(rows[0]);
  }, storeError("getMessage"));

  const getMessages = Effect.fn("RoomStore.getMessages")(function* (
    roomId: RoomId,
    seqs: ReadonlyArray<number>,
  ) {
    if (seqs.length === 0) return [];
    const rows = yield* sql<MessageRow>`
      SELECT * FROM fork_room_messages
      WHERE task_group_id = ${roomId} AND seq IN ${sql.in([...new Set(seqs)])}
      ORDER BY seq
    `.pipe(NodeSqliteClient.readOnly);
    return rows.map(toMessage);
  }, storeError("getMessages"));

  const listMembers = Effect.fn("RoomStore.listMembers")(function* (roomId: RoomId) {
    return yield* currentMembers(roomId).pipe(NodeSqliteClient.readOnly);
  }, storeError("listMembers"));

  const memberOf = Effect.fn("RoomStore.memberOf")(function* (
    threadId: ThreadId,
    scope: ConversationScope = "room",
  ) {
    const rows = yield* sql<MemberRow>`
      SELECT m.task_group_id, m.thread_id, m.generation, m.handle, m.display_name, m.joined_seq,
        m.delivered_seq, m.muted_at, m.joined_at
      FROM fork_room_members m
      JOIN fork_room_state s ON s.task_group_id = m.task_group_id
      WHERE m.thread_id = ${threadId} AND m.left_at IS NULL AND s.status = 'open'
        ${scope === "family" ? sql`AND substr(m.task_group_id, 1, 14) = 'thread-family:'` : sql`AND substr(m.task_group_id, 1, 14) <> 'thread-family:'`}
    `.pipe(NodeSqliteClient.readOnly);
    return rows[0] === undefined ? null : toMember(rows[0]);
  }, storeError("memberOf"));

  const join = Effect.fn("RoomStore.join")(function* (input: {
    readonly roomId: RoomId;
    readonly threadId: ThreadId;
    readonly handle: string;
    readonly now: string;
  }) {
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const state = yield* readStateRow(input.roomId);
        if (state === null || state.status !== "open") return null;
        const current = yield* sql<MemberRow>`
          SELECT * FROM fork_room_members
          WHERE thread_id = ${input.threadId} AND left_at IS NULL
            ${familyRootId(input.roomId) !== null ? sql`AND substr(task_group_id, 1, 14) = 'thread-family:'` : sql`AND substr(task_group_id, 1, 14) <> 'thread-family:'`}
        `;
        if (current[0] !== undefined) return null;
        // Old messages name members by handle, so a thread keeps its handle across generations
        // and no other thread ever takes it.
        const [previous] = yield* sql<MemberRow>`
          SELECT * FROM fork_room_members
          WHERE task_group_id = ${input.roomId} AND thread_id = ${input.threadId}
          ORDER BY generation DESC LIMIT 1
        `;
        const taken = new Set(
          (yield* sql<{ readonly handle: string }>`
            SELECT DISTINCT handle FROM fork_room_members
            WHERE task_group_id = ${input.roomId} AND thread_id <> ${input.threadId}
          `).map((row) => row.handle),
        );
        const handle =
          previous !== undefined && !taken.has(previous.handle)
            ? previous.handle
            : freeRoomHandle(input.handle, taken);
        const generation = (previous?.generation ?? 0) + 1;
        yield* sql`
          INSERT INTO fork_room_members (
            task_group_id, thread_id, generation, handle, display_name, joined_seq, delivered_seq,
            muted_at, joined_at, left_at
          ) VALUES (
            ${input.roomId}, ${input.threadId}, ${generation}, ${handle},
            ${previous?.display_name ?? null}, ${state.last_seq}, ${state.last_seq}, NULL,
            ${input.now}, NULL
          )
        `;
        const notice = yield* insertSystem({
          roomId: input.roomId,
          systemKind: "member-joined",
          args: { handle, threadId: input.threadId },
          text: `@${handle} joined the room.`,
          now: input.now,
        });
        const [row] = yield* sql<MemberRow>`
          SELECT * FROM fork_room_members
          WHERE task_group_id = ${input.roomId} AND thread_id = ${input.threadId}
            AND generation = ${generation}
        `;
        return { member: toMember(row!), notice };
      }),
    );
  }, storeError("join"));

  /** Gives a released wake's budget back when it had spent some. */
  const releaseWake = Effect.fnUntraced(function* (wake: WakeRow, reason: string, now: string) {
    if (
      wake.sender_limits_json !== null &&
      (wake.status === "reserved" || wake.status === "blocked") &&
      wake.batch_seq !== null
    ) {
      yield* sql`
        UPDATE fork_room_batches SET used = MAX(used - 1, 0)
        WHERE task_group_id = ${wake.task_group_id} AND batch_seq = ${wake.batch_seq}
      `;
    }
    yield* sql`
      UPDATE fork_room_wakes SET status = 'released', delivery_id = NULL, reason = ${reason},
        updated_at = ${now}
      WHERE task_group_id = ${wake.task_group_id} AND seq = ${wake.seq}
        AND thread_id = ${wake.thread_id} AND generation = ${wake.generation}
    `;
  });

  const leave = Effect.fn("RoomStore.leave")(function* (input: {
    readonly roomId: RoomId;
    readonly threadId: ThreadId;
    readonly now: string;
  }) {
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const [row] = yield* sql<MemberRow>`
          SELECT * FROM fork_room_members
          WHERE task_group_id = ${input.roomId} AND thread_id = ${input.threadId}
            AND left_at IS NULL
        `;
        if (row === undefined) return null;
        yield* sql`
          UPDATE fork_room_members SET left_at = ${input.now}
          WHERE task_group_id = ${input.roomId} AND thread_id = ${input.threadId}
            AND generation = ${row.generation}
        `;
        const open = yield* sql<WakeRow>`
          SELECT * FROM fork_room_wakes
          WHERE task_group_id = ${input.roomId} AND thread_id = ${input.threadId}
            AND generation = ${row.generation} AND status IN ('reserved', 'held', 'blocked')
        `;
        for (const wake of open) yield* releaseWake(wake, "left", input.now);
        const deliveries = yield* sql<DeliveryRow>`
          SELECT * FROM fork_room_deliveries
          WHERE task_group_id = ${input.roomId} AND thread_id = ${input.threadId}
            AND generation = ${row.generation} AND status IN ('claimed', 'sent')
        `;
        yield* sql`
          UPDATE fork_room_deliveries SET status = 'dropped', updated_at = ${input.now}
          WHERE task_group_id = ${input.roomId} AND thread_id = ${input.threadId}
            AND generation = ${row.generation} AND status = 'claimed'
        `;
        const state = yield* readStateRow(input.roomId);
        const notice =
          state === null
            ? null
            : yield* insertSystem({
                roomId: input.roomId,
                systemKind: "member-left",
                args: { handle: row.handle, threadId: input.threadId },
                text: `@${row.handle} left the room.`,
                now: input.now,
              });
        return { member: toMember(row), notice, openDeliveries: deliveries.map(toDelivery) };
      }),
    );
  }, storeError("leave"));

  const setDisplayName = Effect.fn("RoomStore.setDisplayName")(function* (input: {
    readonly roomId: RoomId;
    readonly threadId: ThreadId;
    readonly displayName: string | null;
  }) {
    const updated = yield* sql`
      UPDATE fork_room_members SET display_name = ${input.displayName}
      WHERE task_group_id = ${input.roomId} AND thread_id = ${input.threadId} AND left_at IS NULL
      RETURNING thread_id
    `;
    return updated.length > 0;
  }, storeError("setDisplayName"));

  const setMuted = Effect.fn("RoomStore.setMuted")(function* (input: {
    readonly roomId: RoomId;
    readonly threadId: ThreadId;
    readonly mutedAt: string | null;
  }) {
    const updated = yield* sql`
      UPDATE fork_room_members SET muted_at = ${input.mutedAt}
      WHERE task_group_id = ${input.roomId} AND thread_id = ${input.threadId} AND left_at IS NULL
      RETURNING thread_id
    `;
    return updated.length > 0;
  }, storeError("setMuted"));

  const readWake = (roomId: string, seq: number, threadId: string, generation: number) =>
    sql<WakeRow>`
      SELECT * FROM fork_room_wakes
      WHERE task_group_id = ${roomId} AND seq = ${seq} AND thread_id = ${threadId}
        AND generation = ${generation}
    `.pipe(Effect.map((rows) => (rows[0] === undefined ? null : toWake(rows[0]))));

  const remind = Effect.fn("RoomStore.remind")(function* (input: {
    readonly roomId: RoomId;
    readonly seq: number;
    readonly threadId: ThreadId;
    readonly generation: number;
    readonly now: string;
  }) {
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const [eligible] = yield* sql<{ readonly batch_seq: number | null }>`
          SELECT w.batch_seq FROM fork_room_wakes w
          JOIN fork_room_messages q ON q.task_group_id = w.task_group_id AND q.seq = w.seq
          JOIN fork_room_members m ON m.task_group_id = w.task_group_id
            AND m.thread_id = w.thread_id AND m.generation = w.generation AND m.left_at IS NULL
          JOIN fork_room_state s ON s.task_group_id = w.task_group_id
          WHERE w.task_group_id = ${input.roomId} AND w.seq = ${input.seq}
            AND w.thread_id = ${input.threadId} AND w.generation = ${input.generation}
            AND w.status = 'delivered' AND w.nudged_at IS NULL
            AND q.author_kind = 'agent' AND q.kind = 'request'
            AND s.status = 'open' AND s.paused_at IS NULL
            AND NOT EXISTS (
              SELECT 1 FROM fork_room_messages r
              WHERE r.task_group_id = w.task_group_id AND r.reply_to_seq = w.seq
                AND r.author_kind = 'agent' AND r.author_thread_id = w.thread_id
                AND r.author_generation = w.generation
            )
        `;
        if (eligible === undefined || eligible.batch_seq === null) return null;
        const spent = yield* sql<{ readonly used: number }>`
          UPDATE fork_room_batches SET used = used + 1
          WHERE task_group_id = ${input.roomId} AND batch_seq = ${eligible.batch_seq}
            AND used < granted
          RETURNING used
        `;
        if (spent.length === 0) return null;
        yield* sql`
          UPDATE fork_room_wakes
          SET status = 'reserved', delivery_id = NULL, reason = 'reminder',
            nudged_at = ${input.now}, updated_at = ${input.now}
          WHERE task_group_id = ${input.roomId} AND seq = ${input.seq}
            AND thread_id = ${input.threadId} AND generation = ${input.generation}
        `;
        return yield* readWake(input.roomId, input.seq, input.threadId, input.generation);
      }),
    );
  }, storeError("remind"));

  const rewake = Effect.fn("RoomStore.rewake")(function* (input: {
    readonly roomId: RoomId;
    readonly threadId: ThreadId;
    readonly seq: number;
    readonly from: ReadonlyArray<RoomWakeStatus>;
    readonly reason: string;
    readonly now: string;
  }) {
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const [member] = yield* sql<MemberRow>`
          SELECT * FROM fork_room_members
          WHERE task_group_id = ${input.roomId} AND thread_id = ${input.threadId}
            AND left_at IS NULL
        `;
        if (member === undefined) return null;
        const existing = yield* readWake(
          input.roomId,
          input.seq,
          input.threadId,
          member.generation,
        );
        if (existing === null) {
          if (!input.from.includes("released")) return null;
          // A request the member never got a wake for, such as a broadcast it was muted for.
          yield* sql`
            INSERT INTO fork_room_wakes (
              task_group_id, seq, thread_id, generation, batch_seq, sender_limits_json, status,
              delivery_id, reason, updated_at
            ) VALUES (
              ${input.roomId}, ${input.seq}, ${input.threadId}, ${member.generation}, NULL, NULL,
              'reserved', NULL, ${input.reason}, ${input.now}
            )
          `;
        } else {
          const inFlight = existing.status === "reserved" && existing.deliveryId !== null;
          if (!input.from.includes(existing.status) || inFlight) return null;
          yield* sql`
            UPDATE fork_room_wakes
            SET status = 'reserved', sender_limits_json = NULL, delivery_id = NULL,
              reason = ${input.reason}, updated_at = ${input.now}
            WHERE task_group_id = ${input.roomId} AND seq = ${input.seq}
              AND thread_id = ${input.threadId} AND generation = ${member.generation}
          `;
        }
        return yield* readWake(input.roomId, input.seq, input.threadId, member.generation);
      }),
    );
  }, storeError("rewake"));

  const setWakeStatus = Effect.fn("RoomStore.setWakeStatus")(function* (input: {
    readonly roomId: RoomId;
    readonly seq: number;
    readonly threadId: ThreadId;
    readonly generation: number;
    readonly status: RoomWakeStatus;
    readonly reason: string | null;
    readonly now: string;
  }) {
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const [row] = yield* sql<WakeRow>`
          SELECT * FROM fork_room_wakes
          WHERE task_group_id = ${input.roomId} AND seq = ${input.seq}
            AND thread_id = ${input.threadId} AND generation = ${input.generation}
        `;
        if (row === undefined) return null;
        if (input.status === "released") {
          yield* releaseWake(row, input.reason ?? "released", input.now);
        } else {
          yield* sql`
            UPDATE fork_room_wakes SET status = ${input.status}, reason = ${input.reason},
              updated_at = ${input.now}
            WHERE task_group_id = ${input.roomId} AND seq = ${input.seq}
              AND thread_id = ${input.threadId} AND generation = ${input.generation}
          `;
        }
        return yield* readWake(input.roomId, input.seq, input.threadId, input.generation);
      }),
    );
  }, storeError("setWakeStatus"));

  const listWakes = Effect.fn("RoomStore.listWakes")(function* (input: {
    readonly roomId: RoomId;
    readonly fromSeq?: number;
    readonly throughSeq?: number;
    readonly openOnly?: boolean;
  }) {
    const rows = yield* sql<WakeRow>`
      SELECT * FROM fork_room_wakes
      WHERE task_group_id = ${input.roomId}
        ${input.fromSeq === undefined ? sql`` : sql`AND seq >= ${input.fromSeq}`}
        ${input.throughSeq === undefined ? sql`` : sql`AND seq <= ${input.throughSeq}`}
        ${input.openOnly === true ? sql`AND status IN ('reserved', 'held', 'blocked')` : sql``}
      ORDER BY seq, thread_id, generation
    `.pipe(NodeSqliteClient.readOnly);
    return rows.map(toWake);
  }, storeError("listWakes"));

  const memberWakes = Effect.fn("RoomStore.memberWakes")(function* (
    member: PendingMember,
    statuses: ReadonlyArray<RoomWakeStatus>,
  ) {
    const rows = yield* sql<WakeRow>`
      SELECT * FROM fork_room_wakes
      WHERE task_group_id = ${member.roomId} AND thread_id = ${member.threadId}
        AND generation = ${member.generation} AND status IN ${sql.in([...statuses])}
      ORDER BY seq
    `.pipe(NodeSqliteClient.readOnly);
    return rows.map(toWake);
  }, storeError("memberWakes"));

  const pendingMembers = Effect.fn("RoomStore.pendingMembers", {
    attributes: routineSpan,
  })(function* () {
    const rows = yield* sql<{
      readonly task_group_id: string;
      readonly thread_id: string;
      readonly generation: number;
    }>`
      SELECT DISTINCT w.task_group_id, w.thread_id, w.generation
      FROM fork_room_wakes w
      JOIN fork_room_state s ON s.task_group_id = w.task_group_id
      JOIN fork_room_members m ON m.task_group_id = w.task_group_id
        AND m.thread_id = w.thread_id AND m.generation = w.generation AND m.left_at IS NULL
      WHERE w.status = 'reserved' AND w.delivery_id IS NULL
        AND s.status = 'open' AND s.paused_at IS NULL
      ORDER BY w.task_group_id, w.thread_id
    `.pipe(NodeSqliteClient.readOnly);
    return rows.map((row) => ({
      roomId: TaskGroupId.make(row.task_group_id),
      threadId: ThreadId.make(row.thread_id),
      generation: row.generation,
    }));
  }, storeError("pendingMembers"));

  const readDelivery = (deliveryId: string) =>
    sql<DeliveryRow>`SELECT * FROM fork_room_deliveries WHERE delivery_id = ${deliveryId}`.pipe(
      Effect.map((rows) => (rows[0] === undefined ? null : toDelivery(rows[0]))),
    );

  const claim = Effect.fn("RoomStore.claim")(function* (input: ClaimInput) {
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const state = yield* readStateRow(input.roomId);
        if (
          state === null ||
          state.status !== "open" ||
          state.paused_at !== null ||
          state.version !== input.expectedVersion
        ) {
          return null;
        }
        const [member] = yield* sql<MemberRow>`
          SELECT * FROM fork_room_members
          WHERE task_group_id = ${input.roomId} AND thread_id = ${input.threadId}
            AND generation = ${input.generation} AND left_at IS NULL
        `;
        if (member === undefined) return null;
        const open = yield* sql`
          SELECT 1 FROM fork_room_deliveries
          WHERE task_group_id = ${input.roomId} AND thread_id = ${input.threadId}
            AND generation = ${input.generation} AND status IN ('claimed', 'sent')
        `;
        if (open.length > 0 || input.wakeSeqs.length === 0) return null;
        const free = yield* sql<{ readonly seq: number }>`
          SELECT seq FROM fork_room_wakes
          WHERE task_group_id = ${input.roomId} AND thread_id = ${input.threadId}
            AND generation = ${input.generation} AND status = 'reserved' AND delivery_id IS NULL
            AND seq IN ${sql.in([...input.wakeSeqs])}
        `;
        if (free.length !== new Set(input.wakeSeqs).size) return null;
        yield* sql`
          INSERT INTO fork_room_deliveries (
            delivery_id, task_group_id, thread_id, generation, from_seq, through_seq, body,
            status, mode, target_run_id, attachments_json, room_version, created_at, updated_at
          ) VALUES (
            ${input.deliveryId}, ${input.roomId}, ${input.threadId}, ${input.generation},
            ${input.fromSeq}, ${input.throughSeq}, ${input.body}, 'claimed',
            ${input.steerRunId === undefined ? "start" : "steer"}, ${input.steerRunId ?? null},
            ${
              input.attachments === undefined || input.attachments.length === 0
                ? null
                : encodeAttachments(input.attachments)
            },
            ${input.expectedVersion}, ${input.now}, ${input.now}
          )
        `;
        yield* sql`
          UPDATE fork_room_wakes SET delivery_id = ${input.deliveryId}, updated_at = ${input.now}
          WHERE task_group_id = ${input.roomId} AND thread_id = ${input.threadId}
            AND generation = ${input.generation} AND seq IN ${sql.in([...input.wakeSeqs])}
        `;
        return yield* readDelivery(input.deliveryId);
      }),
    );
  }, storeError("claim"));

  const setDeliveryStatus = Effect.fn("RoomStore.setDeliveryStatus")(function* (input: {
    readonly deliveryId: RoomDeliveryId;
    readonly from: ReadonlyArray<RoomDeliveryStatus>;
    readonly to: RoomDeliveryStatus;
    readonly now: string;
  }) {
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const delivery = yield* readDelivery(input.deliveryId);
        if (delivery === null || !input.from.includes(delivery.status)) return null;
        yield* sql`
          UPDATE fork_room_deliveries SET status = ${input.to}, updated_at = ${input.now}
          WHERE delivery_id = ${input.deliveryId}
        `;
        switch (input.to) {
          case "consumed":
            yield* sql`
              UPDATE fork_room_wakes SET status = 'delivered', updated_at = ${input.now}
              WHERE delivery_id = ${input.deliveryId} AND status = 'reserved'
            `;
            yield* sql`
              UPDATE fork_room_members
              SET delivered_seq = MAX(delivered_seq, ${delivery.throughSeq})
              WHERE task_group_id = ${delivery.roomId} AND thread_id = ${delivery.threadId}
                AND generation = ${delivery.generation}
            `;
            break;
          case "cancelled":
            // Its wakes go back to the queue, so the next delivery covers them again.
            yield* sql`
              UPDATE fork_room_wakes SET delivery_id = NULL, updated_at = ${input.now}
              WHERE delivery_id = ${input.deliveryId} AND status = 'reserved'
            `;
            break;
          case "dropped": {
            const wakes = yield* sql<WakeRow>`
              SELECT * FROM fork_room_wakes
              WHERE delivery_id = ${input.deliveryId} AND status = 'reserved'
            `;
            for (const wake of wakes) yield* releaseWake(wake, "dropped", input.now);
            break;
          }
          default:
            break;
        }
        return yield* readDelivery(input.deliveryId);
      }),
    );
  }, storeError("setDeliveryStatus"));

  const getDelivery = Effect.fn("RoomStore.getDelivery")(function* (deliveryId: RoomDeliveryId) {
    return yield* readDelivery(deliveryId).pipe(NodeSqliteClient.readOnly);
  }, storeError("getDelivery"));

  const listDeliveries = Effect.fn("RoomStore.listDeliveries", {
    attributes: routineSpan,
  })(function* (input: {
    readonly roomId?: RoomId;
    readonly threadId?: ThreadId;
    readonly ids?: ReadonlyArray<RoomDeliveryId>;
    readonly statuses?: ReadonlyArray<RoomDeliveryStatus>;
  }) {
    if (input.ids !== undefined && input.ids.length === 0) return [];
    const rows = yield* sql<DeliveryRow>`
      SELECT * FROM fork_room_deliveries
      WHERE 1
        ${input.roomId === undefined ? sql`` : sql`AND task_group_id = ${input.roomId}`}
        ${input.threadId === undefined ? sql`` : sql`AND thread_id = ${input.threadId}`}
        ${input.ids === undefined ? sql`` : sql`AND delivery_id IN ${sql.in([...input.ids])}`}
        ${input.statuses === undefined ? sql`` : sql`AND status IN ${sql.in([...input.statuses])}`}
      ORDER BY created_at, rowid
    `.pipe(NodeSqliteClient.readOnly);
    return rows.map(toDelivery);
  }, storeError("listDeliveries"));

  const isUnread = Effect.fn("RoomStore.isUnread")(function* (roomId: RoomId) {
    const rows = yield* sql<{ readonly unread: number }>`
      SELECT activity_seq > read_seq AS unread FROM fork_room_state WHERE task_group_id = ${roomId}
    `.pipe(NodeSqliteClient.readOnly);
    return rows[0]?.unread === 1;
  }, storeError("isUnread"));

  const markRead = Effect.fn("RoomStore.markRead")(function* (input: {
    readonly roomId: RoomId;
    readonly throughSeq: number;
  }) {
    yield* sql`
      UPDATE fork_room_state SET read_seq = MAX(read_seq, MIN(${input.throughSeq}, last_seq))
      WHERE task_group_id = ${input.roomId}
    `;
  }, storeError("markRead"));

  const hasRoomHistory = Effect.fn("RoomStore.hasRoomHistory")(function* (
    threadIds: ReadonlyArray<ThreadId>,
  ) {
    if (threadIds.length === 0) return false;
    const rows = yield* sql`
      SELECT 1 FROM fork_room_deliveries
      WHERE thread_id IN ${sql.in([...threadIds])}
        AND status IN ('sent', 'consumed', 'finished')
      LIMIT 1
    `.pipe(NodeSqliteClient.readOnly);
    return rows.length > 0;
  }, storeError("hasRoomHistory"));

  return RoomStore.of({
    getState,
    getNotice,
    setNotice,
    listStates,
    open,
    close,
    control,
    replenishBudget,
    post,
    appendSystem,
    listMessages,
    searchMessages,
    getMessage,
    getMessages,
    listMembers,
    memberOf,
    join,
    leave,
    setDisplayName,
    setMuted,
    rewake,
    remind,
    setWakeStatus,
    listWakes,
    memberWakes,
    pendingMembers,
    claim,
    setDeliveryStatus,
    getDelivery,
    listDeliveries,
    isUnread,
    markRead,
    hasRoomHistory,
  });
});

export const layer = Layer.effect(RoomStore, make);

export const roomMessageIdForMcp = (namespace: string, requestKey: string) =>
  RoomMessageId.make(`room:mcp:${encodeURIComponent(namespace)}:${encodeURIComponent(requestKey)}`);

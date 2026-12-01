import {
  CommandId,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadShell,
  type RoomDelivery,
  RoomDeliveryId,
  type RoomId,
  type RunId,
  type ThreadId,
  roomRunOwner,
} from "@t3tools/contracts";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";

import { assertTargetWithinLimits } from "../mcp/threadAccess.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { forkParked } from "../serverActivation.ts";
import { buildRoomDigest, type RosterEntry } from "./roomDigest.ts";
import {
  checkoutKeyOf,
  continuesRun,
  isMemberIdle,
  isWriter,
  needsReprime,
  writerBlocking,
  type CheckoutMember,
} from "./roomRuns.ts";
import * as RoomService from "./RoomService.ts";
import * as RoomStore from "./RoomStore.ts";
import * as RoomThreads from "./RoomThreads.ts";

/** Unread messages a digest reads at most; older ones fold into a pointer. */
const DIGEST_LOAD_LIMIT = 300;
const RECENT_RUNS = 20;

const TERMINAL: ReadonlySet<OrchestrationV2Run["status"]> = new Set([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
  "rolled_back",
]);

export class RoomDeliveryWorker extends Context.Service<
  RoomDeliveryWorker,
  {
    /** One pass: follow every unfinished delivery, then deliver to members that are free. */
    readonly sweep: Effect.Effect<void>;
  }
>()("t3/room/RoomDeliveryWorker") {}

const workspaceOf = (shell: OrchestrationV2ThreadShell) =>
  shell.worktreePath === null
    ? "project checkout"
    : `worktree ${shell.branch ?? shell.worktreePath.split("/").at(-1) ?? shell.worktreePath}`;

const make = Effect.gen(function* () {
  const rooms = yield* RoomService.RoomService;
  const store = yield* RoomStore.RoomStore;
  const threads = yield* RoomThreads.RoomThreads;
  const lock = yield* Semaphore.make(1);
  const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));
  // A run that refused a steer gets none again; its wakes wait for the member to be idle.
  const refusedSteers = new Set<RunId>();

  const publishDelivery = (roomId: RoomId, delivery: RoomStore.StoredDelivery | null) =>
    delivery === null
      ? Effect.void
      : rooms.publish(roomId, [
          { type: "deliveries", deliveries: [RoomStore.publicDelivery(delivery)] },
        ]);

  const publishMemberWakes = Effect.fn("RoomDeliveryWorker.publishMemberWakes")(function* (
    delivery: Pick<RoomDelivery, "threadId" | "generation"> & { readonly roomId: RoomId },
    seqs: ReadonlyArray<number>,
  ) {
    if (seqs.length === 0) return;
    const wakes = yield* store.memberWakes(
      { roomId: delivery.roomId, threadId: delivery.threadId, generation: delivery.generation },
      ["reserved", "held", "blocked", "delivered", "released"],
    );
    const wanted = new Set(seqs);
    yield* rooms.publish(delivery.roomId, [
      {
        type: "wakes",
        wakes: wakes.filter((wake) => wanted.has(wake.seq)).map(RoomStore.publicWake),
      },
    ]);
  });

  const move = Effect.fn("RoomDeliveryWorker.move")(function* (
    delivery: RoomStore.StoredDelivery,
    from: ReadonlyArray<RoomDelivery["status"]>,
    to: RoomDelivery["status"],
  ) {
    const wakeSeqs = (yield* store.listWakes({ roomId: delivery.roomId }))
      .filter(
        (wake) =>
          wake.deliveryId === delivery.id ||
          (wake.threadId === delivery.threadId &&
            wake.generation === delivery.generation &&
            wake.seq >= delivery.fromSeq &&
            wake.seq <= delivery.throughSeq),
      )
      .map((wake) => wake.seq);
    const updated = yield* store.setDeliveryStatus({
      deliveryId: delivery.id,
      from,
      to,
      now: yield* now,
    });
    if (updated === null) return null;
    yield* publishDelivery(delivery.roomId, updated);
    yield* publishMemberWakes(delivery, wakeSeqs);
    if (to === "consumed" || to === "cancelled" || to === "dropped") {
      yield* rooms.publishRoom(delivery.roomId, { state: true, members: true });
    }
    return updated;
  });

  /** Sends a claimed delivery. Its command id makes a resend after a crash land once. */
  const send = Effect.fn("RoomDeliveryWorker.send")(function* (delivery: RoomStore.StoredDelivery) {
    const shell = yield* threads.getShell(delivery.threadId);
    if (shell === null || shell.deletedAt !== null) {
      yield* move(delivery, ["claimed"], "dropped");
      return;
    }
    const state = yield* store.getState(delivery.roomId);
    if (state === null || state.status !== "open" || state.pausedAt !== null) {
      yield* move(delivery, ["claimed"], "cancelled");
      return;
    }
    if (yield* threads.hasGuestShare(delivery.threadId)) {
      yield* threads.closeGuestShare({
        threadId: delivery.threadId,
        commandId: CommandId.make(`room:guest-share-close:${delivery.id}`),
      });
    }
    if (delivery.mode === "steer" && delivery.targetRunId !== null) {
      const runId = delivery.targetRunId;
      const steered = yield* threads
        .steer({
          threadId: delivery.threadId,
          runId,
          commandId: CommandId.make(`room:delivery:${delivery.id}`),
          messageId: delivery.messageId,
          text: delivery.body,
          attachments: delivery.attachments,
        })
        .pipe(
          Effect.as(true),
          Effect.catchTags({
            RoomThreadsError: () =>
              Effect.logInfo("room.delivery.steer-refused", {
                deliveryId: delivery.id,
                runId,
              }).pipe(Effect.as(false)),
          }),
        );
      if (steered) {
        yield* move(delivery, ["claimed"], "sent");
        return;
      }
      // Nothing reached the member; its wakes go back for a delivery once it is idle.
      refusedSteers.add(runId);
      yield* move(delivery, ["claimed"], "cancelled");
      yield* rooms.requestWork;
      return;
    }
    const sent = yield* threads
      .send({
        projectId: shell.projectId,
        threadId: delivery.threadId,
        commandId: CommandId.make(`room:delivery:${delivery.id}`),
        messageId: delivery.messageId,
        text: delivery.body,
        attachments: delivery.attachments,
      })
      .pipe(
        Effect.as("sent" as const),
        Effect.catchTags({
          RoomThreadsError: (error) =>
            error.permanent
              ? Effect.succeed("dropped" as const)
              : Effect.logWarning("room.delivery.send-failed", { deliveryId: delivery.id }).pipe(
                  Effect.as("retry" as const),
                ),
        }),
      );
    if (sent === "retry") return;
    yield* move(delivery, ["claimed"], sent);
  });

  /** Whether the run that took a delivery's message, or an automatic continuation of it, still runs. */
  const stillWorking = (
    taken: OrchestrationV2Run,
    shell: OrchestrationV2ThreadShell,
    runs: ReadonlyArray<OrchestrationV2Run>,
  ) =>
    runs.some(
      (run) =>
        (!TERMINAL.has(run.status) || run.id === shell.activeRunId) &&
        continuesRun(runs, run.id, taken.id),
    );

  /**
   * After a member's turn completed, wakes it once more for each member's request the turn read
   * but did not answer. The store skips wakes already reminded, answered, paused or out of budget.
   */
  const remindUnanswered = Effect.fn("RoomDeliveryWorker.remindUnanswered")(function* (
    delivery: RoomStore.StoredDelivery,
  ) {
    const delivered = (yield* store.memberWakes(delivery, ["delivered"])).filter(
      (wake) => wake.deliveryId === delivery.id,
    );
    const reminded: Array<RoomStore.StoredWake> = [];
    for (const wake of delivered) {
      const again = yield* store.remind({
        roomId: delivery.roomId,
        seq: wake.seq,
        threadId: wake.threadId,
        generation: wake.generation,
        now: yield* now,
      });
      if (again !== null) reminded.push(again);
    }
    if (reminded.length === 0) return;
    yield* rooms.publish(delivery.roomId, [
      { type: "wakes", wakes: reminded.map(RoomStore.publicWake) },
    ]);
    yield* rooms.publishRoom(delivery.roomId, { state: true });
  });

  /**
   * A steer counts once the run it joined ends, as the orchestrator judges unread steers: read, its
   * wakes are delivered; not, they go back for the next delivery and no new turn starts for it.
   */
  const settleSteer = Effect.fn("RoomDeliveryWorker.settleSteer")(function* (
    delivery: RoomStore.StoredDelivery,
    runId: RunId,
  ) {
    const runs = yield* threads.getRuns(delivery.threadId, { latest: 1, runIds: [runId] });
    const run = runs.find((candidate) => candidate.id === runId);
    if (run !== undefined && !TERMINAL.has(run.status)) return;
    const state = yield* threads.steerState(delivery.threadId, runId, delivery.messageId);
    if (state === "read") {
      const consumed = yield* move(delivery, ["sent"], "consumed");
      const finished = consumed === null ? null : yield* move(consumed, ["consumed"], "finished");
      if (finished !== null && run?.status === "completed") yield* remindUnanswered(finished);
    } else {
      yield* move(delivery, ["sent"], "cancelled");
    }
    yield* rooms.requestWork;
  });

  const follow = Effect.fn("RoomDeliveryWorker.follow")(function* (
    delivery: RoomStore.StoredDelivery,
  ) {
    if (delivery.status === "claimed") return yield* send(delivery);
    const shell = yield* threads.getShell(delivery.threadId);
    if (shell === null || shell.deletedAt !== null) {
      if (delivery.status === "sent") yield* move(delivery, ["sent"], "dropped");
      else yield* move(delivery, ["consumed"], "finished");
      return;
    }
    const taken = yield* threads.getMessageRun(delivery.threadId, delivery.messageId);
    if (delivery.status === "sent") {
      if (!taken.found) {
        // The send may not have committed; its command id makes this land at most once.
        yield* move(delivery, ["sent"], "claimed");
        const reclaimed = yield* store.getDelivery(delivery.id);
        if (reclaimed !== null) yield* send(reclaimed);
        return;
      }
      if (delivery.mode === "steer" && delivery.targetRunId !== null) {
        return yield* settleSteer(delivery, delivery.targetRunId);
      }
      const run = taken.run;
      if (run === null) return;
      if (run.startedAt !== null) {
        yield* move(delivery, ["sent"], "consumed");
      } else if (TERMINAL.has(run.status)) {
        // Cancelled before it started: its wakes go back, and the next delivery covers them.
        yield* move(delivery, ["sent"], "cancelled");
        yield* rooms.requestWork;
        return;
      } else {
        return;
      }
    }
    const runs = yield* threads.getRuns(delivery.threadId, {
      latest: RECENT_RUNS,
      ...(taken.run === null ? {} : { runIds: [taken.run.id] }),
    });
    if (taken.run === null || !stillWorking(taken.run, shell, runs)) {
      const finished = yield* move(delivery, ["consumed"], "finished");
      const taker = taken.run;
      const last =
        taker === null
          ? undefined
          : runs
              .filter((run) => continuesRun(runs, run.id, taker.id))
              .toSorted((left, right) => left.ordinal - right.ordinal)
              .at(-1);
      if (finished !== null && last?.status === "completed") yield* remindUnanswered(finished);
      yield* rooms.requestWork;
    }
  });

  const deliverableWakes = Effect.fn("RoomDeliveryWorker.deliverableWakes")(function* (
    member: RoomStore.CurrentMember,
    shell: OrchestrationV2ThreadShell,
    roster: ReadonlyArray<RoomStore.CurrentMember>,
  ) {
    const wakes = (yield* store.memberWakes(member, ["reserved"])).filter(
      (wake) => wake.deliveryId === null,
    );
    const allowed: Array<RoomStore.StoredWake> = [];
    for (const wake of wakes) {
      const permitted =
        wake.senderLimits === null ||
        (yield* assertTargetWithinLimits(wake.senderLimits, shell).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        ));
      if (permitted) {
        allowed.push(wake);
        continue;
      }
      const blocked = yield* store.setWakeStatus({
        roomId: member.roomId,
        seq: wake.seq,
        threadId: member.threadId,
        generation: member.generation,
        status: "blocked",
        reason: "modes",
        now: yield* now,
      });
      const trigger = yield* store.getMessage(member.roomId, wake.seq);
      const author = trigger?.author;
      const sender =
        author?.type === "agent"
          ? (roster.find((candidate) => candidate.threadId === author.threadId)?.handle ??
            author.handle)
          : "member";
      const notice = yield* store.appendSystem({
        roomId: member.roomId,
        systemKind: "wake-blocked",
        args: { sender, target: member.handle, seq: String(wake.seq), threadId: member.threadId },
        text: `@${sender} runs with fewer permissions than @${member.handle}, so its #${wake.seq} waits for you to wake @${member.handle}.`,
        now: yield* now,
      });
      const items = [
        ...(blocked === null
          ? []
          : [{ type: "wakes" as const, wakes: [RoomStore.publicWake(blocked)] }]),
        ...(notice === null
          ? []
          : [{ type: "message" as const, message: RoomService.forWire(notice) }]),
      ];
      yield* rooms.publish(member.roomId, items);
    }
    return allowed;
  });

  const anchorRun = Effect.fn("RoomDeliveryWorker.anchorRun")(function* (
    member: RoomStore.CurrentMember,
  ) {
    const previous = (yield* store.listDeliveries({
      threadId: member.threadId,
      statuses: ["consumed", "finished"],
    })).filter(
      (delivery) => delivery.roomId === member.roomId && delivery.generation === member.generation,
    );
    const last = previous.at(-1);
    if (last === undefined) return null;
    return (yield* threads.getMessageRun(member.threadId, last.messageId)).run;
  });

  const digestFor = Effect.fn("RoomDeliveryWorker.digestFor")(function* (input: {
    readonly member: RoomStore.CurrentMember;
    readonly roster: ReadonlyArray<RoomStore.CurrentMember>;
    readonly shells: ReadonlyMap<ThreadId, OrchestrationV2ThreadShell>;
    readonly wakes: ReadonlyArray<RoomStore.StoredWake>;
    readonly lastSeq: number;
    readonly goalSeq: number | null;
    readonly title: string;
  }) {
    const { member } = input;
    const anchor = yield* anchorRun(member);
    const runs = yield* threads.getRuns(member.threadId, {
      latest: RECENT_RUNS,
      ...(anchor === null ? {} : { runIds: [anchor.id] }),
    });
    const sinceAnchor =
      anchor === null
        ? []
        : runs.filter((run) => run.ordinal > anchor.ordinal).map((run) => run.id);
    const reprime = needsReprime({
      anchorRunId: anchor?.id ?? null,
      runs,
      compactedSinceAnchor:
        anchor !== null && (yield* threads.anyCompaction(member.threadId, sinceAnchor)),
    });
    const visibleFrom = reprime
      ? member.joinedSeq
      : Math.max(member.joinedSeq, member.deliveredSeq);
    const page = (yield* store.listMessages({
      roomId: member.roomId,
      beforeSeq: input.lastSeq + 1,
      limit: DIGEST_LOAD_LIMIT,
    })).filter((message) => message.seq > visibleFrom);
    const firstLoaded = page[0]?.seq;
    const triggers = yield* store.getMessages(
      member.roomId,
      input.wakes.map((wake) => wake.seq),
    );
    const goal =
      input.goalSeq === null ? null : yield* store.getMessage(member.roomId, input.goalSeq);
    const checkouts = new Map<string, Array<string>>();
    for (const candidate of input.roster) {
      const candidateShell = input.shells.get(candidate.threadId);
      if (candidateShell === undefined) continue;
      const key = checkoutKeyOf(candidateShell);
      checkouts.set(key, [...(checkouts.get(key) ?? []), candidate.handle]);
    }
    const roster: Array<RosterEntry> = input.roster.flatMap((candidate) => {
      const candidateShell = input.shells.get(candidate.threadId);
      if (candidateShell === undefined) return [];
      const sharing = (checkouts.get(checkoutKeyOf(candidateShell)) ?? []).filter(
        (handle) => handle !== candidate.handle,
      );
      return [
        {
          threadId: candidate.threadId,
          handle: candidate.handle,
          model: candidateShell.modelSelection.model,
          workspace: workspaceOf(candidateShell),
          sharesCheckoutWith: sharing,
          writer: isWriter(candidateShell),
        },
      ];
    });
    const body = buildRoomDigest({
      roomTitle: input.title,
      you: { threadId: member.threadId, handle: member.handle },
      roster,
      goal,
      triggers,
      visible: page,
      deliveredSeq: member.deliveredSeq,
      reprime,
      notLoaded:
        page.length === DIGEST_LOAD_LIMIT && firstLoaded !== undefined
          ? { from: visibleFrom + 1, through: firstLoaded - 1 }
          : null,
    });
    return body;
  });

  /**
   * The member's running turn a delivery may steer into: one this room's delivery to this same
   * member generation started (or an automatic continuation of it), in a session that steers
   * without interrupting tools. Never a private turn, and never another room's.
   */
  const steerTargetFor = Effect.fn("RoomDeliveryWorker.steerTargetFor")(function* (
    member: RoomStore.CurrentMember,
    shell: OrchestrationV2ThreadShell,
  ) {
    const runId = shell.activeRunId;
    if (runId === null || refusedSteers.has(runId) || shell.pendingRuntimeRequest !== null) {
      return null;
    }
    const runs = yield* threads.getRuns(member.threadId, { latest: RECENT_RUNS, runIds: [runId] });
    const owner = roomRunOwner(
      runs,
      yield* store.listDeliveries({ threadId: member.threadId }),
      runId,
    );
    if (owner?.roomId !== member.roomId || owner.generation !== member.generation) return null;
    const target = yield* threads.steerTarget(member.threadId, runId);
    return target?.steerable === true ? target : null;
  });

  /** Claims and sends the next delivery to every member that is free to take one. */
  const deliverPending = Effect.fn("RoomDeliveryWorker.deliverPending")(function* () {
    const pending = yield* store.pendingMembers();
    const byRoom = new Map<RoomId, Array<RoomStore.PendingMember>>();
    for (const member of pending) {
      byRoom.set(member.roomId, [...(byRoom.get(member.roomId) ?? []), member]);
    }
    for (const [roomId, waiting] of byRoom) {
      const state = yield* store.getState(roomId);
      if (state === null || state.status !== "open" || state.pausedAt !== null) continue;
      const group = yield* threads.getGroup(roomId);
      if (group === null || group.archivedAt !== null) {
        // An archived or deleted group's pending wakes lapse rather than wake anyone later.
        for (const member of waiting) {
          for (const wake of yield* store.memberWakes(member, ["reserved", "held", "blocked"])) {
            yield* store.setWakeStatus({
              roomId,
              seq: wake.seq,
              threadId: member.threadId,
              generation: member.generation,
              status: "released",
              reason: "group-archived",
              now: yield* now,
            });
          }
        }
        continue;
      }
      const roster = yield* store.listMembers(roomId);
      const shells = new Map<ThreadId, OrchestrationV2ThreadShell>();
      for (const member of roster) {
        const shell = yield* threads.getShell(member.threadId);
        if (shell !== null && shell.deletedAt === null) shells.set(member.threadId, shell);
      }
      const unfinished = yield* store.listDeliveries({
        roomId,
        statuses: ["claimed", "sent", "consumed"],
      });
      const inFlight = new Set(
        unfinished
          .filter((delivery) => delivery.status !== "consumed")
          .map((delivery) => delivery.threadId),
      );
      // Writers take turns only at the room's own work: a turn the user started in a member's
      // thread is theirs to run alongside, as it would be outside the room.
      const doingRoomWork = new Set(unfinished.map((delivery) => delivery.threadId));
      const checkout = (member: RoomStore.CurrentMember): CheckoutMember | null => {
        const shell = shells.get(member.threadId);
        if (shell === undefined) return null;
        return {
          threadId: member.threadId,
          handle: member.handle,
          checkoutKey: checkoutKeyOf(shell),
          writer: isWriter(shell),
          busy: doingRoomWork.has(member.threadId),
        };
      };
      for (const pendingMember of waiting) {
        const member = roster.find(
          (candidate) =>
            candidate.threadId === pendingMember.threadId &&
            candidate.generation === pendingMember.generation,
        );
        const shell = shells.get(pendingMember.threadId);
        if (member === undefined || shell === undefined || shell.archivedAt !== null) continue;
        if (inFlight.has(member.threadId)) continue;
        let steer: RoomThreads.RoomSteerTarget | null = null;
        if (isMemberIdle(shell)) {
          const self = checkout(member);
          const others = roster.flatMap((candidate) => {
            const entry = checkout(candidate);
            return entry === null ? [] : [entry];
          });
          if (self !== null && writerBlocking(self, others) !== null) continue;
        } else {
          // A steer starts no new work in the checkout, so it does not wait for other writers.
          steer = yield* steerTargetFor(member, shell);
          if (steer === null) continue;
        }
        const wakes = yield* deliverableWakes(member, shell, roster);
        if (wakes.length === 0) continue;
        // A member gets the files of the user's messages that woke it.
        const attachments = (yield* store.getMessages(
          roomId,
          wakes.map((wake) => wake.seq),
        )).flatMap((message) =>
          message.author.type === "user" ? (message.attachments ?? []) : [],
        );
        // A session that restarts its turn for a steer's files waits for the member to be idle.
        if (steer !== null && attachments.length > 0 && !steer.acceptsAttachments) continue;
        const current = yield* store.getState(roomId);
        if (current === null || current.status !== "open" || current.pausedAt !== null) break;
        const body = yield* digestFor({
          member,
          roster,
          shells,
          wakes,
          lastSeq: current.lastSeq,
          goalSeq: current.goalSeq,
          title: group.title,
        });
        const claimed = yield* store.claim({
          roomId,
          threadId: member.threadId,
          generation: member.generation,
          expectedVersion: current.version,
          deliveryId: RoomDeliveryId.make(yield* randomUuidV4),
          fromSeq: member.deliveredSeq + 1,
          throughSeq: current.lastSeq,
          wakeSeqs: wakes.map((wake) => wake.seq),
          body,
          ...(steer === null ? {} : { steerRunId: steer.run.id }),
          attachments,
          now: yield* now,
        });
        if (claimed === null) continue;
        inFlight.add(member.threadId);
        doingRoomWork.add(member.threadId);
        yield* publishDelivery(roomId, claimed);
        yield* publishMemberWakes(
          claimed,
          wakes.map((wake) => wake.seq),
        );
        yield* send(claimed);
      }
    }
  });

  const sweep = Effect.gen(function* () {
    for (const delivery of yield* store.listDeliveries({
      statuses: ["claimed", "sent", "consumed"],
    })) {
      yield* follow(delivery).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("room.delivery.follow-failed", { deliveryId: delivery.id, cause }),
        ),
      );
    }
    yield* deliverPending();
  }).pipe(
    Effect.catchCause((cause) => Effect.logWarning("room.delivery.sweep-failed", { cause })),
    lock.withPermits(1),
    Effect.withSpan("RoomDeliveryWorker.sweep"),
  );

  return RoomDeliveryWorker.of({ sweep });
});

export const layer = Layer.effect(RoomDeliveryWorker, make);

/** Runs the worker: after anything that may make a delivery possible, and every scheduler tick. */
export const layerLoop = Layer.effectDiscard(
  Effect.gen(function* () {
    const worker = yield* RoomDeliveryWorker;
    const rooms = yield* RoomService.RoomService;
    const scheduler = yield* Scheduler.Scheduler;
    yield* forkParked(Effect.forever(rooms.awaitWork.pipe(Effect.andThen(worker.sweep))));
    yield* scheduler.register("room-delivery", rooms.requestWork);
  }),
);

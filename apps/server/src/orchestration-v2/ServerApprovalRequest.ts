import { CommandId, NodeId, type ProviderSessionId, RuntimeRequestId, type ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent, OrchestrationV2ExecutionNode, OrchestrationV2InternalCommand, OrchestrationV2ProviderTurn, OrchestrationV2Run, OrchestrationV2RuntimeRequest, OrchestrationV2ThreadProjection, OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderApprovalOption, ProviderRequestKind } from "@t3tools/contracts/providerPolicy";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";

import type * as ProjectionStore from "./ProjectionStore.ts";
import type * as ThreadManagement from "./ThreadManagementService.ts";
import * as HotSwapMcpDrain from "../providerKeeper/hotSwapMcpDrain.ts";

const SERVER_APPROVAL_REQUEST_PREFIX = "runtime-request:server-approval:";
const DEFAULT_SERVER_APPROVAL_TIMEOUT_MS = 10 * 60 * 1_000;

export const SERVER_APPROVAL_OPTIONS: ReadonlyArray<ProviderApprovalOption> = [
  { decision: "decline", label: "Decline" },
  { decision: "accept", label: "Approve" },
];

export const isServerApprovalRequestId = (requestId: RuntimeRequestId): boolean =>
  requestId.startsWith(SERVER_APPROVAL_REQUEST_PREFIX);

export const makeServerApprovalRequestId = (id: string): RuntimeRequestId =>
  RuntimeRequestId.make(`${SERVER_APPROVAL_REQUEST_PREFIX}${id}`);

export const makeServerApprovalNodeId = (id: string): NodeId =>
  NodeId.make(`node:server-approval:${id}`);

export const makeServerApprovalTurnItemId = (requestId: RuntimeRequestId): TurnItemId =>
  TurnItemId.make(`turn-item:approval:${requestId}`);

const isActiveRunStatus = (status: OrchestrationV2Run["status"]): boolean =>
  status === "preparing" || status === "starting" || status === "running" || status === "waiting";

const isTerminalRunStatus = (status: OrchestrationV2Run["status"]): boolean =>
  status === "completed" ||
  status === "failed" ||
  status === "cancelled" ||
  status === "interrupted" ||
  status === "rolled_back";

type ApprovalRequestRecordCommand = Extract<
  OrchestrationV2InternalCommand,
  { readonly type: "approval_request.record" }
>;

type ApprovalWaitMatch = {
  readonly status: "approved" | "declined" | "cancelled" | "restarting";
  readonly settledInEventStore: boolean;
};

export const dispatchServerApprovalRequestRecord = Effect.fn(
  "Orchestrator.dispatchServerApprovalRequestRecord",
)(function* <EDispatch, EProjection>(
  command: ApprovalRequestRecordCommand,
  deps: {
    readonly projectionStore: ProjectionStore.ProjectionStoreV2Shape;
    readonly providerTurnForRun: (
      projection: Pick<OrchestrationV2ThreadProjection, "providerTurns" | "attempts">,
      run: OrchestrationV2Run,
    ) => OrchestrationV2ProviderTurn | undefined;
    readonly nextTurnItemOrdinal: (
      projection: Pick<OrchestrationV2ThreadProjection, "thread"> &
        Partial<Pick<OrchestrationV2ThreadProjection, "turnItems">>,
    ) => Effect.Effect<number, EProjection>;
    readonly emitEvent: <Event extends OrchestrationV2DomainEvent>(
      event: Omit<Event, "id">,
    ) => Effect.Effect<Event, EDispatch>;
    readonly fail: (cause: string) => EDispatch;
    readonly projectionError: (cause: unknown) => EProjection;
  },
): Effect.fn.Return<void, EDispatch | EProjection> {
  if (!isServerApprovalRequestId(command.requestId)) {
    return yield* Effect.fail(
      deps.fail(`Request ${command.requestId} is not a server-owned approval request.`),
    );
  }

  if (command.approvalStatus === "cancelled") {
    const context = yield* deps.projectionStore
      .getRuntimeResponseContext(command.threadId, command.requestId)
      .pipe(Effect.mapError(deps.projectionError));
    const existing = context.request;
    if (existing === undefined || existing.status !== "pending") return;
    const now = yield* DateTime.now;
    const providerMeta =
      context.session === undefined
        ? {}
        : {
            driver: context.session.driver,
            providerInstanceId: context.session.providerInstanceId,
          };
    yield* deps.emitEvent({
      type: "runtime-request.updated",
      threadId: command.threadId,
      ...(context.node?.runId == null ? {} : { runId: context.node.runId }),
      nodeId: existing.nodeId,
      ...providerMeta,
      occurredAt: now,
      payload: {
        ...existing,
        status: "cancelled",
        resolvedAt: now,
        responseCapability: {
          type: "not_resumable",
          reason: command.cancelReason ?? "The approval request ended before it was answered.",
        },
      },
    });
    if (context.node !== undefined) {
      yield* deps.emitEvent({
        type: "node.updated",
        threadId: command.threadId,
        ...(context.node.runId === null ? {} : { runId: context.node.runId }),
        nodeId: context.node.id,
        ...providerMeta,
        occurredAt: now,
        payload: {
          ...context.node,
          status: "cancelled",
          completedAt: now,
        },
      });
    }
    if (context.item !== undefined) {
      yield* deps.emitEvent({
        type: "turn-item.updated",
        threadId: command.threadId,
        ...(context.item.runId === null ? {} : { runId: context.item.runId }),
        ...(context.item.nodeId === null ? {} : { nodeId: context.item.nodeId }),
        ...providerMeta,
        occurredAt: now,
        payload: {
          ...context.item,
          status: "cancelled",
          completedAt: now,
          updatedAt: now,
        },
      });
    }
    return;
  }

  const projection = yield* deps.projectionStore
    .getThreadRecords(
      command.threadId,
      [
        "runs",
        "providerThreads",
        "providerSessions",
        "providerTurns",
        "attempts",
        "runtimeRequests",
        "turnItems",
      ],
      {
        turnItemTypes: ["approval_request"],
        messageRoles: [],
      },
    )
    .pipe(Effect.mapError(deps.projectionError));

  const existing = projection.runtimeRequests.find(
    (candidate) => candidate.id === command.requestId,
  );
  if (existing !== undefined) return;

  const run = projection.runs.find((candidate) => candidate.id === command.runId);
  if (run === undefined) {
    return yield* Effect.fail(deps.fail(`Run ${command.runId} was not found.`));
  }
  if (!isActiveRunStatus(run.status)) {
    return yield* Effect.fail(deps.fail(`Run ${command.runId} is no longer active.`));
  }
  if (run.rootNodeId !== command.parentNodeId) {
    return yield* Effect.fail(
      deps.fail(`Node ${command.parentNodeId} is not the root of run ${command.runId}.`),
    );
  }

  const providerThread = projection.providerThreads.find(
    (candidate) => candidate.id === run.providerThreadId,
  );
  const providerSessionId = providerThread?.providerSessionId ?? command.providerSessionId;
  const providerSession = projection.providerSessions.find(
    (candidate) => candidate.id === providerSessionId,
  );
  const providerTurnId = deps.providerTurnForRun(projection, run)?.id ?? null;
  const now = yield* DateTime.now;
  const ordinal = yield* deps.nextTurnItemOrdinal(projection);

  const node: OrchestrationV2ExecutionNode = {
    id: command.nodeId,
    threadId: command.threadId,
    runId: command.runId,
    parentNodeId: command.parentNodeId,
    rootNodeId: command.parentNodeId,
    kind: "approval_request",
    status: "waiting",
    countsForRun: false,
    providerThreadId: run.providerThreadId,
    providerTurnId,
    nativeItemRef: null,
    runtimeRequestId: command.requestId,
    checkpointScopeId: null,
    startedAt: now,
    completedAt: null,
  };
  const runtimeRequest: OrchestrationV2RuntimeRequest = {
    id: command.requestId,
    nodeId: command.nodeId,
    providerTurnId,
    nativeRequestRef: null,
    kind: command.requestKind,
    status: "pending",
    responseCapability: {
      type: "live",
      providerSessionId,
    },
    createdAt: now,
    resolvedAt: null,
  };
  const turnItem: OrchestrationV2TurnItem = {
    id: makeServerApprovalTurnItemId(command.requestId),
    threadId: command.threadId,
    runId: command.runId,
    nodeId: command.nodeId,
    providerThreadId: run.providerThreadId,
    providerTurnId,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "waiting",
    title: null,
    startedAt: now,
    completedAt: null,
    updatedAt: now,
    type: "approval_request",
    requestId: command.requestId,
    requestKind: command.requestKind,
    prompt: command.prompt,
    ...(command.reason === undefined ? {} : { reason: command.reason }),
    ...(command.appName === undefined ? {} : { appName: command.appName }),
    ...(command.options === undefined ? {} : { options: command.options }),
  };

  const eventMeta = {
    threadId: command.threadId,
    runId: command.runId,
    nodeId: command.nodeId,
    providerInstanceId: run.providerInstanceId,
    ...(providerSession === undefined ? {} : { driver: providerSession.driver }),
    occurredAt: now,
  };
  yield* deps.emitEvent({ ...eventMeta, type: "node.updated", payload: node });
  yield* deps.emitEvent({
    ...eventMeta,
    type: "runtime-request.updated",
    payload: runtimeRequest,
  });
  yield* deps.emitEvent({ ...eventMeta, type: "turn-item.updated", payload: turnItem });
});

export type ThreadApprovalOutcome =
  | { readonly status: "approved" }
  | { readonly status: "declined" }
  | { readonly status: "cancelled" }
  | { readonly status: "timed_out" }
  | { readonly status: "restarting"; readonly reason: string }
  | { readonly status: "unavailable"; readonly reason: string };

/**
 * Shows an approval card on the calling thread through T3's own runtime-request channel and waits
 * for the user's decision without relying on MCP client elicitation.
 */
export const requestThreadApproval = Effect.fn("ServerApprovalRequest.requestThreadApproval")(
  function* (input: {
    readonly threads: Pick<
      ThreadManagement.ThreadManagementServiceShape,
      "getThreadRecords" | "dispatch" | "streamStoredEventsFrom"
    >;
    readonly threadId: ThreadId;
    readonly providerInstanceId: ProviderInstanceId;
    readonly providerSessionId: ProviderSessionId;
    readonly requestKind?: ProviderRequestKind;
    readonly prompt: string;
    readonly reason?: string | undefined;
    readonly appName?: string | undefined;
    readonly options?: ReadonlyArray<ProviderApprovalOption> | undefined;
    readonly timeoutMs?: number | undefined;
  }): Effect.fn.Return<ThreadApprovalOutcome, never, SecureRandom.SecureRandom> {
    const hotSwapDrain = Option.getOrUndefined(
      yield* Effect.serviceOption(HotSwapMcpDrain.HotSwapMcpDrain),
    );
    if (hotSwapDrain?.isDraining() === true) {
      return {
        status: "restarting" as const,
        reason:
          "T3 Code is restarting for an update, so it cannot ask for approval right now. Retry the action shortly.",
      };
    }
    const records = yield* input.threads
      .getThreadRecords(input.threadId, ["runs"])
      .pipe(Effect.orElseSucceed(() => undefined));
    if (records === undefined) {
      return {
        status: "unavailable" as const,
        reason: "Could not load the calling thread for approval.",
      };
    }
    const run = records.runs
      .filter((candidate) => isActiveRunStatus(candidate.status))
      .toSorted((left, right) => right.ordinal - left.ordinal)[0];
    if (
      run === undefined ||
      run.rootNodeId === null ||
      run.providerInstanceId !== input.providerInstanceId
    ) {
      return {
        status: "unavailable" as const,
        reason: "Approval requires an active run owned by this MCP provider session.",
      };
    }

    const random = yield* SecureRandom.SecureRandom;
    const id = yield* random.uuidV4();
    const requestId = makeServerApprovalRequestId(id);
    const nodeId = makeServerApprovalNodeId(id);
    const runId = run.id;
    const parentNodeId = run.rootNodeId;
    const requestKind = input.requestKind ?? "mcp-elicitation";
    const options = input.options ?? SERVER_APPROVAL_OPTIONS;

    const record = (approvalStatus: "pending" | "cancelled", cancelReason?: string) =>
      input.threads.dispatch({
        type: "approval_request.record",
        commandId: CommandId.make(`server-approval:${id}:${approvalStatus}`),
        threadId: input.threadId,
        runId,
        parentNodeId,
        nodeId,
        requestId,
        providerSessionId: input.providerSessionId,
        requestKind,
        prompt: input.prompt,
        ...(input.reason === undefined ? {} : { reason: input.reason }),
        ...(input.appName === undefined ? {} : { appName: input.appName }),
        options,
        approvalStatus,
        ...(cancelReason === undefined ? {} : { cancelReason }),
      });

    const cancelCard = (cancelReason: string) =>
      record("cancelled", cancelReason).pipe(
        Effect.asVoid,
        Effect.catch((error) =>
          Effect.logWarning("Could not close a server approval request card", {
            requestId,
            errorTag: error._tag,
          }),
        ),
      );

    const result = yield* Effect.acquireUseRelease(
      record("pending"),
      (pending) => {
        const waitForDecision = input.threads
          .streamStoredEventsFrom({
            threadId: input.threadId,
            afterSequence: pending.sequence,
          })
          .pipe(
            Stream.filterMap(({ event }): Result.Result<ApprovalWaitMatch, void> => {
              if (
                event.type === "runtime-request.updated" &&
                event.payload.id === requestId &&
                event.payload.status !== "pending"
              ) {
                const status =
                  event.payload.status === "resolved" && event.payload.decision === "accept"
                    ? ("approved" as const)
                    : event.payload.status === "resolved"
                      ? ("declined" as const)
                      : ("cancelled" as const);
                return Result.succeed({ status, settledInEventStore: true });
              }
              if (
                event.type === "run.updated" &&
                event.payload.id === runId &&
                (isTerminalRunStatus(event.payload.status) ||
                  event.payload.rootNodeId !== parentNodeId)
              ) {
                return Result.succeed({ status: "cancelled", settledInEventStore: false });
              }
              if (event.type === "thread.deleted") {
                return Result.succeed({ status: "cancelled", settledInEventStore: false });
              }
              return Result.failVoid;
            }),
            Stream.runHead,
          );
        const raced =
          hotSwapDrain === undefined
            ? waitForDecision
            : Effect.raceFirst(
                waitForDecision,
                hotSwapDrain.awaitDraining.pipe(
                  Effect.as(
                    Option.some<ApprovalWaitMatch>({
                      status: "restarting",
                      settledInEventStore: false,
                    }),
                  ),
                ),
              );
        return raced.pipe(
          Effect.timeoutOption(
            Duration.millis(input.timeoutMs ?? DEFAULT_SERVER_APPROVAL_TIMEOUT_MS),
          ),
        );
      },
      (_, exit) => {
        if (
          Exit.isSuccess(exit) &&
          Option.isSome(exit.value) &&
          Option.isSome(exit.value.value) &&
          exit.value.value.value.settledInEventStore
        ) {
          return Effect.void;
        }
        const cancelReason =
          Exit.isSuccess(exit) && Option.isNone(exit.value)
            ? "The approval request timed out."
            : Exit.isSuccess(exit) &&
                Option.isSome(exit.value) &&
                Option.isSome(exit.value.value) &&
                exit.value.value.value.status === "restarting"
              ? "T3 Code is restarting for an update; the approval request closed before it was answered."
              : "The approval request ended before it was answered.";
        return cancelCard(cancelReason);
      },
    ).pipe(
      Effect.map((timed): ThreadApprovalOutcome => {
        if (Option.isNone(timed)) return { status: "timed_out" };
        if (Option.isNone(timed.value)) return { status: "cancelled" };
        if (timed.value.value.status === "restarting") {
          return {
            status: "restarting",
            reason:
              "T3 Code is restarting for an update, so the approval prompt closed before it was answered. Retry the action.",
          };
        }
        return { status: timed.value.value.status };
      }),
      Effect.orElseSucceed((): ThreadApprovalOutcome => ({
        status: "unavailable",
        reason: "Could not display the approval request on this thread.",
      })),
    );

    return result;
  },
);

// @effect-diagnostics nodeBuiltinImport:off -- invokes the host-owned Python bridge script via node:child_process.
import { OrchestratorMcpFailure, ProviderSessionId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import { requestThreadApproval } from "../../../orchestration-v2/ServerApprovalRequest.ts";
import * as Project from "../../../project/ProjectService.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { assertFullAccess, assertLiveCaller, loadCaller, unavailable } from "../../threadAccess.ts";
import { callerLinkOrigin } from "../../linkOrigin.ts";
import { SharedLocalToolkit } from "./tools.ts";

const denied = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

interface BridgeResult {
  readonly output: string;
  readonly exitCode: number;
  readonly truncated: boolean;
}

export function invokeBridge(
  home: string,
  request: Readonly<Record<string, unknown>>,
  signal: AbortSignal,
) {
  return new Promise<BridgeResult>((resolve, reject) => {
    const bridge = NodePath.join(home, ".t3", "shared", "mcp", "bridge.py");
    const child = NodeChildProcess.execFile(
      "/usr/bin/python3",
      ["-I", bridge],
      { cwd: home, signal, timeout: 240_000, maxBuffer: 2 * 1024 * 1024 },
      (error, stdout) => {
        if (error) {
          reject(new Error("The local shared-tool bridge is unavailable or timed out."));
          return;
        }
        try {
          const value: unknown = JSON.parse(stdout);
          if (
            typeof value !== "object" ||
            value === null ||
            !("output" in value) ||
            typeof value.output !== "string" ||
            !("exitCode" in value) ||
            typeof value.exitCode !== "number" ||
            !("truncated" in value) ||
            typeof value.truncated !== "boolean"
          )
            throw new Error("Invalid bridge response");
          resolve({ output: value.output, exitCode: value.exitCode, truncated: value.truncated });
        } catch {
          reject(new Error("The local shared-tool bridge returned an invalid response."));
        }
      },
    );
    // A failed spawn can close the pipe before the write completes.
    child.stdin?.on("error", () => {});
    child.stdin?.end(JSON.stringify(request));
  });
}

const run = Effect.fn("SharedLocalTools.run")(function* (
  mode: "catalog" | "query" | "action",
  input: Readonly<Record<string, unknown>>,
) {
  const caller = yield* loadCaller();
  yield* assertLiveCaller(caller);
  if (
    caller.caller === undefined ||
    caller.scope.sharedLocal !== true ||
    callerLinkOrigin(caller) !== undefined
  ) {
    return yield* denied("Shared tools are available only to an active local project thread.");
  }
  if (mode === "action") {
    yield* assertFullAccess(caller, "Shared actions require a full-access/default thread.");
  }
  const projects = yield* Project.ProjectService;
  const project = yield* projects
    .getById(caller.caller.projectId)
    .pipe(Effect.mapError(unavailable));
  if (Option.isNone(project)) return yield* denied("This thread has no project.");
  const home = yield* HostProcess.HomeDirectory;
  const call = (requestMode: string) =>
    Effect.tryPromise({
      try: (signal) =>
        invokeBridge(
          home,
          {
            mode: requestMode,
            input,
            project: project.value.workspaceRoot,
            cwd: caller.caller?.worktreePath ?? project.value.workspaceRoot,
          },
          signal,
        ),
      catch: () =>
        new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: "The host has no available shared-tool bridge, or the operation timed out.",
        }),
    });
  if (mode === "action" && input.operation === "remote.action") {
    const preview = yield* call("preview");
    if (preview.exitCode !== 0) return preview;
    const threadScope = caller.scope.thread;
    if (threadScope === undefined) {
      return yield* denied(
        "Remote write approval requires an active local project thread. No request was sent.",
      );
    }
    const reason =
      typeof input.reason === "string" && input.reason.trim().length > 0
        ? input.reason.trim()
        : undefined;
    const approval = yield* requestThreadApproval({
      threads: caller.threads,
      threadId: threadScope.threadId,
      providerInstanceId: threadScope.providerInstanceId,
      providerSessionId: ProviderSessionId.make(threadScope.providerSessionId),
      requestKind: "mcp-elicitation",
      prompt: preview.output,
      appName: "remote.action",
      reason,
    });
    if (approval.status !== "approved") {
      return yield* denied(
        approval.status === "unavailable"
          ? `${approval.reason} No request was sent.`
          : approval.status === "timed_out"
            ? "The remote write approval timed out. No request was sent."
            : "The remote write was not approved. No request was sent.",
      );
    }
    const fresh = yield* loadCaller();
    yield* assertLiveCaller(fresh);
    yield* assertFullAccess(fresh, "Shared actions require a full-access/default thread.");
    if (
      fresh.caller === undefined ||
      fresh.scope.sharedLocal !== true ||
      callerLinkOrigin(fresh) !== undefined
    ) {
      return yield* denied("Shared tools are available only to an active local project thread.");
    }
  }
  return yield* call(mode);
});

export const layer = McpToolAccess.toLayer(SharedLocalToolkit, {
  t3_shared_tools: McpToolAccess.readsAsCaller((input) => run("catalog", input)),
  t3_shared_query: McpToolAccess.readsAsCaller((input) => run("query", input)),
  t3_shared_action: McpToolAccess.actsAsCaller((input) => run("action", input)),
});

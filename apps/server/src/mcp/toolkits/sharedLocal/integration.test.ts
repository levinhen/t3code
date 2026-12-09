import { expect, it } from "@effect/vitest";
import { NodeHttpServer } from "@effect/platform-node";
import { HttpBody, HttpClient, HttpRouter } from "effect/http";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2StoredEvent,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import { McpSchema, McpServer } from "effect/ai";
import * as Project from "../../../project/ProjectService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectionStore from "../../../orchestration-v2/ProjectionStore.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpSessionRegistry from "../../McpSessionRegistry.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import { SharedLocalToolkit } from "./tools.ts";
import { layer } from "./handlers.ts";

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "test", version: "1" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

it.effect(
  "serves the same catalog to the three provider thread types without provider configuration",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const folder = path.join(home, ".t3", "shared", "mcp");
      yield* fs.makeDirectory(folder, { recursive: true });
      yield* fs.writeFileString(
        path.join(folder, "bridge.py"),
        'import json,sys\nr=json.load(sys.stdin)\nprint(json.dumps({"output": r["mode"] + ":" + r["project"], "exitCode": 0, "truncated": False}))\n',
      );
      const threadId = ThreadId.make("thread:shared-test");
      for (const provider of ["codex", "claudeAgent", "antigravity"]) {
        const providerInstanceId = ProviderInstanceId.make(provider);
        const runId = RunId.make(`run:${provider}`);
        const rootNodeId = NodeId.make(`node:root:${provider}`);
        const now = DateTime.makeUnsafe("2026-12-09T06:00:00.000Z");
        let decision: "accept" | "decline" | undefined = "accept";
        let hasActiveRun = true;
        const recordedPrompts: Array<string> = [];
        const storedEvents: Array<OrchestrationV2StoredEvent> = [];
        const events = yield* PubSub.unbounded<OrchestrationV2StoredEvent>();
        let sequence = 0;

        const harness = McpHttpServer.toolkitRegistration(SharedLocalToolkit, layer).pipe(
          Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
          Layer.provide(
            Layer.mock(ThreadManagement.ThreadManagementService)({
              getThreadShell: (id) =>
                Effect.succeed({ ...liveThreadShell(id), providerInstanceId }),
              getThreadRecords: () =>
                Effect.succeed({
                  runs: hasActiveRun
                    ? [
                        {
                          id: runId,
                          threadId,
                          ordinal: 1,
                          providerInstanceId,
                          modelSelection: { instanceId: providerInstanceId, model: "test" },
                          providerThreadId: ProviderThreadId.make(`pt:${provider}`),
                          userMessageId: MessageId.make(`msg:${provider}`),
                          rootNodeId,
                          activeAttemptId: RunAttemptId.make(`attempt:${provider}`),
                          status: "running" as const,
                          requestedAt: now,
                          startedAt: now,
                          completedAt: null,
                          checkpointId: null,
                          contextHandoffId: null,
                        },
                      ]
                    : [],
                } as never),
              dispatch: (command: OrchestrationV2ServerCommand) =>
                Effect.gen(function* () {
                  sequence += 1;
                  if (
                    command.type === "approval_request.record" &&
                    command.approvalStatus === "pending"
                  ) {
                    const pendingSequence = sequence;
                    recordedPrompts.push(command.prompt);
                    const reply = decision;
                    if (reply !== undefined) {
                      const nextSeq = sequence + 1;
                      sequence = nextSeq;
                      const stored: OrchestrationV2StoredEvent = {
                        sequence: nextSeq,
                        commandId: null,
                        event: {
                          id: EventId.make(`evt:${nextSeq}`),
                          type: "runtime-request.updated",
                          threadId,
                          runId,
                          nodeId: command.nodeId,
                          occurredAt: now,
                          payload: {
                            id: command.requestId,
                            nodeId: command.nodeId,
                            providerTurnId: null,
                            nativeRequestRef: null,
                            kind: command.requestKind,
                            status: "resolved",
                            responseCapability: {
                              type: "live",
                              providerSessionId: ProviderSessionId.make(`provider:${provider}`),
                            },
                            createdAt: now,
                            resolvedAt: now,
                            decision: reply,
                          },
                        },
                      };
                      storedEvents.push(stored);
                      yield* PubSub.publish(events, stored);
                    }
                    return { sequence: pendingSequence, storedEvents: [] };
                  }
                  return { sequence, storedEvents: [] };
                }),
              streamStoredEventsFrom: (input) =>
                Stream.concat(
                  Stream.fromIterable(
                    storedEvents.filter((entry) => entry.sequence > (input?.afterSequence ?? 0)),
                  ),
                  Stream.fromPubSub(events),
                ),
            }),
          ),
          Layer.provide(
            Layer.mock(Project.ProjectService)({
              getById: () =>
                Effect.succeedSome({
                  id: ProjectId.make("project:mcp-test"),
                  title: "Test project",
                  workspaceRoot: "/project/test",
                  defaultModelSelection: null,
                  scripts: [],
                  createdAt: "2026-01-01T00:00:00.000Z",
                  updatedAt: "2026-01-01T00:00:00.000Z",
                  deletedAt: null,
                }),
            }),
          ),
        );
        yield* Effect.gen(function* () {
          const mcp = yield* McpServer.McpServer;
          expect(mcp.tools.map(({ tool }) => tool.name).sort()).toEqual([
            "t3_shared_action",
            "t3_shared_query",
            "t3_shared_tools",
          ]);
          const invocation = {
            environmentId: EnvironmentId.make("env:shared-test"),
            requestNamespace: "shared-test",
            thread: { threadId, providerInstanceId, providerSessionId: `provider:${provider}` },
            client: undefined,
            capabilities: new Set(["orchestration"] as const),
            issuedAt: 1,
            sharedLocal: true,
          };
          // Stateless HTTP MCP clients (like Antigravity) advertise no elicitation capability.
          const call = (name: string, args: Record<string, unknown>) =>
            mcp
              .callTool({ name, arguments: args })
              .pipe(
                Effect.provideService(McpSchema.McpServerClient, client),
                Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
                Effect.provideService(HostProcess.HomeDirectory, home),
              );
          const result = yield* call("t3_shared_tools", {});
          expect(result.structuredContent).toEqual({
            output: "catalog:/project/test",
            exitCode: 0,
            truncated: false,
          });

          const disabled = yield* mcp.callTool({ name: "t3_shared_tools", arguments: {} }).pipe(
            Effect.provideService(McpSchema.McpServerClient, client),
            Effect.provideService(McpInvocationContext.McpInvocationContext, {
              ...invocation,
              sharedLocal: false,
            }),
            Effect.provideService(HostProcess.HomeDirectory, home),
            Effect.exit,
          );
          expect(JSON.stringify(disabled)).not.toContain("catalog:/project/test");

          const action = { operation: "remote.action", arguments: {}, reason: "synthetic test" };
          decision = "accept";
          const approved = yield* call("t3_shared_action", action);
          expect(recordedPrompts).toContain("preview:/project/test");
          expect(approved.structuredContent).toEqual({
            output: "action:/project/test",
            exitCode: 0,
            truncated: false,
          });

          decision = "decline";
          const declined = yield* call("t3_shared_action", action);
          expect(JSON.stringify(declined)).toContain("not approved");
          expect(JSON.stringify(declined)).not.toContain("action:/project/test");

          hasActiveRun = false;
          const inactive = yield* call("t3_shared_action", action);
          expect(JSON.stringify(inactive)).toContain("requires an active run");
          expect(JSON.stringify(inactive)).not.toContain("action:/project/test");
        }).pipe(Effect.provide(harness));
      }
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("advertises shared tools only to the registered project root over MCP HTTP", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const allowed = path.join(home, "allowed");
      const other = path.join(home, "other");
      const registry = path.join(home, ".t3", "shared", "mcp");
      for (const dir of [allowed, other, registry]) {
        yield* fs.makeDirectory(dir, { recursive: true });
      }
      yield* fs.writeFileString(
        path.join(registry, "registry.json"),
        JSON.stringify({ projects: [allowed] }),
      );
      const scope = (token: string) => ({
        environmentId: EnvironmentId.make("env:scope-test"),
        requestNamespace: token,
        thread: {
          threadId: ThreadId.make(token),
          providerInstanceId: ProviderInstanceId.make("codex"),
          providerSessionId: token,
        },
        client: undefined,
        capabilities: new Set(["orchestration"] as const),
        issuedAt: 1,
      });
      const projection = (id: ThreadId) => ({
        ...liveThreadShell(id),
        projectId: ProjectId.make(id),
      });
      const server = McpHttpServer.layerMcpTransport(
        McpHttpServer.toolkitRegistration(SharedLocalToolkit, layer),
      ).pipe(
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(
          Layer.mock(McpSessionRegistry.McpSessionRegistry)({
            resolve: (token) =>
              Effect.succeed(token === "allowed" || token === "other" ? scope(token) : undefined),
          }),
        ),
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(ThreadManagement.ThreadManagementService)({
              getThreadShell: (id) => Effect.succeed(projection(id)),
            }),
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getThreadShell: (id) => Effect.succeed(projection(id)),
            }),
            Layer.mock(Project.ProjectService)({
              getById: (id) =>
                Effect.succeedSome({
                  id,
                  title: id,
                  workspaceRoot: id === "allowed" ? allowed : other,
                  defaultModelSelection: null,
                  scripts: [],
                  createdAt: "2026-01-01T00:00:00.000Z",
                  updatedAt: "2026-01-01T00:00:00.000Z",
                  deletedAt: null,
                }),
            }),
            NodeServices.layer,
            NodeCrypto.layer,
          ),
        ),
      );
      yield* HttpRouter.serve(server, { disableListenLog: true, disableLogger: true }).pipe(
        Layer.build,
        Effect.provideService(HostProcess.HomeDirectory, home),
      );
      const http = yield* HttpClient.HttpClient;
      const list = (token: string) =>
        Effect.gen(function* () {
          const headers = {
            accept: "application/json, text/event-stream",
            authorization: `Bearer ${token}`,
          };
          const init = yield* http.post("/mcp", {
            headers,
            body: HttpBody.text(
              JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: "initialize",
                params: {
                  protocolVersion: "2025-06-18",
                  capabilities: {},
                  clientInfo: { name: "test", version: "1" },
                },
              }),
              "application/json",
            ),
          });
          const response = yield* http.post("/mcp", {
            headers: {
              ...headers,
              "mcp-session-id": init.headers["mcp-session-id"]!,
              "mcp-protocol-version": "2025-06-18",
            },
            body: HttpBody.text(
              JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
              "application/json",
            ),
          });
          const body = (yield* response.json) as {
            result: { tools: ReadonlyArray<{ name: string }> };
          };
          return body.result.tools.map((tool) => tool.name).sort();
        });
      expect(yield* list("allowed")).toEqual([
        "t3_shared_action",
        "t3_shared_query",
        "t3_shared_tools",
      ]);
      expect(yield* list("other")).toEqual([]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

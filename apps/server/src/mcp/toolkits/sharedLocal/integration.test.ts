import { expect, it } from "@effect/vitest";
import { NodeHttpServer } from "@effect/platform-node";
import { HttpBody, HttpClient, HttpRouter } from "effect/http";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { McpSchema, McpServer } from "effect/ai";
import { join } from "node:path";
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
      const home = yield* fs.makeTempDirectoryScoped();
      const folder = join(home, ".t3", "shared", "mcp");
      yield* fs.makeDirectory(folder, { recursive: true });
      yield* fs.writeFileString(
        join(folder, "bridge.py"),
        'import json,sys\nr=json.load(sys.stdin)\nprint(json.dumps({"output": r["mode"] + ":" + r["project"], "exitCode": 0, "truncated": False}))\n',
      );
      const threadId = ThreadId.make("thread:shared-test");
      for (const provider of ["codex", "claudeAgent", "antigravity"]) {
        const providerInstanceId = ProviderInstanceId.make(provider);
        const harness = McpHttpServer.toolkitRegistration(SharedLocalToolkit, layer).pipe(
          Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
          Layer.provide(
            Layer.mock(ThreadManagement.ThreadManagementService)({
              getThreadShell: (id) =>
                Effect.succeed({ ...liveThreadShell(id), providerInstanceId }),
            }),
          ),
          Layer.provide(
            Layer.mock(Project.ProjectService)({
              getById: () =>
                Effect.succeed(
                  Option.some({
                    id: ProjectId.make("project:mcp-test"),
                    title: "Test project",
                    workspaceRoot: "/project/test",
                    defaultModelSelection: null,
                    scripts: [],
                    createdAt: "2026-01-01T00:00:00.000Z",
                    updatedAt: "2026-01-01T00:00:00.000Z",
                    deletedAt: null,
                  }),
                ),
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
            thread: { threadId, providerInstanceId, providerSessionId: "provider:shared-test" },
            client: undefined,
            capabilities: new Set(["orchestration"] as const),
            issuedAt: 1,
            sharedLocal: true,
          };
          const call = (name: string, args: Record<string, unknown>, mcpClient = client) =>
            mcp
              .callTool({ name, arguments: args })
              .pipe(
                Effect.provideService(McpSchema.McpServerClient, mcpClient),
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
          const unavailable = yield* call("t3_shared_action", action);
          expect(JSON.stringify(unavailable)).toContain("cannot request approval");
          const approvingClient = McpSchema.McpServerClient.of({
            ...client,
            clientCapabilities: { elicitation: {} },
            getClient: Effect.succeed({
              listRoots: () => Effect.die("unused"),
              createMessage: () => Effect.die("unused"),
              elicit: (request) => {
                expect(request.message).toBe("preview:/project/test");
                return Effect.succeed({ action: "accept" as const, content: { approve: true } });
              },
            }),
          });
          const approved = yield* call("t3_shared_action", action, approvingClient);
          expect(approved.structuredContent).toEqual({
            output: "action:/project/test",
            exitCode: 0,
            truncated: false,
          });
        }).pipe(Effect.provide(harness));
      }
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("advertises shared tools only to the registered project root over MCP HTTP", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped();
      const allowed = join(home, "allowed");
      const other = join(home, "other");
      const registry = join(home, ".t3", "shared", "mcp");
      for (const path of [allowed, other, registry]) {
        yield* fs.makeDirectory(path, { recursive: true });
      }
      yield* fs.writeFileString(
        join(registry, "registry.json"),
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
                Effect.succeed(
                  Option.some({
                    id,
                    title: id,
                    workspaceRoot: id === "allowed" ? allowed : other,
                    defaultModelSelection: null,
                    scripts: [],
                    createdAt: "2026-01-01T00:00:00.000Z",
                    updatedAt: "2026-01-01T00:00:00.000Z",
                    deletedAt: null,
                  }),
                ),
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

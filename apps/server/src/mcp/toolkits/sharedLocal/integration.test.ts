import { expect, it } from "@effect/vitest";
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

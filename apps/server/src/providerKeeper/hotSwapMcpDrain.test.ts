// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch-in-effect -- Tests exercise real Node HTTP servers and Unix drain sockets over loopback.
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { Tool, Toolkit } from "effect/ai";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { HttpBody, HttpRouter, HttpServerResponse } from "effect/http";
import { describe, expect } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { MCP_HTTP_PATH } from "../httpCors.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as HotSwapMcpDrain from "./hotSwapMcpDrain.ts";

const listenServer = (server: NodeHttp.Server) =>
  new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        reject(new Error("Unexpected HTTP server address"));
        return;
      }
      resolve(address.port);
    });
  });

const closeServer = (server: NodeHttp.Server) =>
  new Promise<void>((resolve) => {
    server.close(() => resolve());
  });

const requestDrainSocket = (socketPath: string) =>
  new Promise<string>((resolve, reject) => {
    const socket = NodeNet.connect(socketPath);
    let output = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      output += chunk;
    });
    socket.once("end", () => resolve(output.trim()));
    socket.once("error", reject);
  });

describe("HotSwapMcpDrain", () => {
  it.effect("waits for in-flight POST requests while rejecting new ones with 503 draining", () =>
    Effect.gen(function* () {
      const drain = yield* HotSwapMcpDrain.make();
      const started = yield* Deferred.make<void>();
      const allowFinish = yield* Deferred.make<void>();

      const inFlight = yield* Effect.forkChild(
        HotSwapMcpDrain.trackMcpRequest(drain, { method: "POST", headers: {} }, () =>
          Effect.gen(function* () {
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(allowFinish);
            return HttpServerResponse.jsonUnsafe({ ok: true });
          }),
        ),
      );
      yield* Deferred.await(started);
      expect(drain.inFlightCount()).toBe(1);

      const draining = yield* Effect.forkChild(drain.beginDrain({ timeoutMs: 30_000 }));
      yield* Effect.yieldNow;
      expect(drain.isDraining()).toBe(true);

      const rejected = yield* HotSwapMcpDrain.trackMcpRequest(
        drain,
        { method: "POST", headers: {} },
        () => Effect.succeed(HttpServerResponse.jsonUnsafe({ ok: true })),
      );
      expect(rejected.status).toBe(503);
      expect(rejected.headers[HotSwapMcpDrain.HOT_SWAP_MCP_DRAIN_HEADER]).toBe("1");
      expect(rejected.headers["retry-after"]).toBe("1");
      expect(rejected.headers.connection).toBe("close");

      yield* Deferred.succeed(allowFinish, undefined);
      const finished = yield* Fiber.join(inFlight);
      expect(finished.status).toBe(200);
      expect(yield* Fiber.join(draining)).toEqual({ drained: true, remaining: 0 });
    }),
  );

  it.effect("caps drain wait at timeoutMs when an in-flight call stays open", () =>
    Effect.gen(function* () {
      const drain = yield* HotSwapMcpDrain.make();
      const release = drain.enter();
      expect(release).toBeDefined();

      const draining = yield* Effect.forkChild(drain.beginDrain({ timeoutMs: 5_000 }));
      yield* Effect.yieldNow;
      yield* TestClock.adjust("5 seconds");
      expect(yield* Fiber.join(draining)).toEqual({ drained: false, remaining: 1 });

      release?.();
      expect(drain.inFlightCount()).toBe(0);
    }),
  );

  it.effect(
    "tracks streaming POST responses until completion and interrupts events/stream on drain",
    () =>
      Effect.gen(function* () {
        const drain = yield* HotSwapMcpDrain.make();
        const releaseStream = yield* Deferred.make<void>();
        const postResponse = yield* HotSwapMcpDrain.trackMcpRequest(
          drain,
          { method: "POST", headers: {} },
          () =>
            Effect.succeed(
              HttpServerResponse.raw(null).pipe(
                HttpServerResponse.setBody(
                  HttpBody.stream(
                    Stream.fromEffect(
                      Deferred.await(releaseStream).pipe(
                        Effect.as(new TextEncoder().encode("data: {}\n\n")),
                      ),
                    ),
                    "text/event-stream",
                  ),
                ),
              ),
            ),
        );
        const sseResponse = yield* HotSwapMcpDrain.trackMcpRequest(
          drain,
          { method: "POST", headers: { "mcp-method": "events/stream" } },
          () =>
            Effect.succeed(
              HttpServerResponse.raw(null).pipe(
                HttpServerResponse.setBody(HttpBody.stream(Stream.never, "text/event-stream")),
              ),
            ),
        );
        const subscriptionResponse = yield* HotSwapMcpDrain.trackMcpRequest(
          drain,
          { method: "POST", headers: {} },
          ({ markLongLived }) => {
            markLongLived();
            return Effect.succeed(
              HttpServerResponse.raw(null).pipe(
                HttpServerResponse.setBody(HttpBody.stream(Stream.never, "text/event-stream")),
              ),
            );
          },
        );
        // Only the tool POST holds a drain lease; events/stream and subscriptions/listen do not.
        expect(drain.inFlightCount()).toBe(1);

        const sseDone = yield* Effect.forkChild(
          sseResponse.body._tag === "Stream"
            ? Stream.runDrain(Stream.orDie(sseResponse.body.stream))
            : Effect.void,
        );
        const subscriptionDone = yield* Effect.forkChild(
          subscriptionResponse.body._tag === "Stream"
            ? Stream.runDrain(Stream.orDie(subscriptionResponse.body.stream))
            : Effect.void,
        );
        const postDone = yield* Effect.forkChild(
          postResponse.body._tag === "Stream"
            ? Stream.runDrain(Stream.orDie(postResponse.body.stream))
            : Effect.void,
        );

        const draining = yield* Effect.forkChild(drain.beginDrain({ timeoutMs: 30_000 }));
        yield* Effect.yieldNow;
        // Both long-lived streams close immediately when drain begins.
        yield* Fiber.join(sseDone);
        yield* Fiber.join(subscriptionDone);
        expect(drain.inFlightCount()).toBe(1);

        yield* Deferred.succeed(releaseStream, undefined);
        yield* Fiber.join(postDone);
        expect(yield* Fiber.join(draining)).toEqual({ drained: true, remaining: 0 });
      }),
  );

  it.live("drains an observed Node HTTP server via the local Unix drain socket", () =>
    Effect.gen(function* () {
      const stateDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-drain-test-"));
      try {
        const configLayer = Layer.succeed(ServerConfig.ServerConfig, {
          stateDir,
        } as ServerConfig.ServerConfig["Service"]);
        yield* Effect.gen(function* () {
          const drain = yield* HotSwapMcpDrain.HotSwapMcpDrain;
          const slowStarted = yield* Deferred.make<void>();
          let releaseSlow!: () => void;
          const server = drain.observeHttpServer(
            NodeHttp.createServer((request, response) => {
              if (drain.isDraining()) {
                response
                  .writeHead(503, {
                    "retry-after": "1",
                    connection: "close",
                    [HotSwapMcpDrain.HOT_SWAP_MCP_DRAIN_HEADER]: "1",
                    "content-type": "application/json",
                  })
                  .end(JSON.stringify({ status: "draining" }));
                return;
              }
              if (request.method === "POST" && request.url === MCP_HTTP_PATH) {
                Deferred.doneUnsafe(slowStarted, Effect.void);
                void new Promise<void>((done) => {
                  releaseSlow = done;
                }).then(() => {
                  response
                    .writeHead(200, { "content-type": "application/json" })
                    .end(JSON.stringify({ ok: true }));
                });
                return;
              }
              response.writeHead(404).end();
            }),
          );
          const port = yield* Effect.promise(() => listenServer(server));
          yield* Effect.addFinalizer(() => Effect.promise(() => closeServer(server)));

          const slowFetch = Effect.promise(() =>
            fetch(`http://127.0.0.1:${port}${MCP_HTTP_PATH}`, {
              method: "POST",
              body: "{}",
            }).then(async (res) => ({ status: res.status, json: await res.json() })),
          );
          const slowFiber = yield* Effect.forkChild(slowFetch);
          yield* Deferred.await(slowStarted);

          const drainFiber = yield* Effect.forkChild(
            Effect.promise(() =>
              requestDrainSocket(HotSwapMcpDrain.drainSocketPath(stateDir, process.pid)),
            ),
          );
          yield* drain.awaitDraining;

          const rejected = yield* Effect.promise(() =>
            fetch(`http://127.0.0.1:${port}${MCP_HTTP_PATH}`, {
              method: "POST",
              body: "{}",
            }),
          );
          expect(rejected.status).toBe(503);
          expect(rejected.headers.get(HotSwapMcpDrain.HOT_SWAP_MCP_DRAIN_HEADER)).toBe("1");

          releaseSlow();
          const slowResponse = yield* Fiber.join(slowFiber);
          expect(slowResponse).toEqual({ status: 200, json: { ok: true } });
          expect(JSON.parse(yield* Fiber.join(drainFiber))).toEqual({
            drained: true,
            remaining: 0,
          });
        }).pipe(
          Effect.provide(HotSwapMcpDrain.layer.pipe(Layer.provide(configLayer))),
          Effect.scoped,
        );
      } finally {
        NodeFS.rmSync(stateDir, { recursive: true, force: true });
      }
    }),
  );

  it.live(
    "closes live POST /mcp subscriptions/listen streams on drain without blocking on them while waiting for in-flight tools/call",
    () =>
      Effect.gen(function* () {
        const stateDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-mcp-drain-e2e-"));
        try {
          const toolStarted = yield* Deferred.make<void>();
          const releaseTool = yield* Deferred.make<void>();
          const SlowToolkit = Toolkit.make(
            Tool.make("slow_ping", {
              description: "Waits until released.",
              success: Schema.Struct({ ok: Schema.Boolean }),
            }),
          );
          const drain = yield* HotSwapMcpDrain.make();
          const rawServer = drain.observeHttpServer(NodeHttp.createServer());
          const httpServerLayer = NodeHttpServer.layer(() => rawServer, {
            host: "127.0.0.1",
            port: 0,
          });
          const fakeEnvironment = Layer.succeed(ServerEnvironment.ServerEnvironment, {
            getEnvironmentId: Effect.succeed(EnvironmentId.make("environment-drain-e2e")),
            getDescriptor: Effect.die("unused"),
          });
          const registryLayer = McpSessionRegistry.layer.pipe(
            Layer.provide(httpServerLayer),
            Layer.provide(fakeEnvironment),
            Layer.provide(NodeCrypto.layer),
            Layer.provide(NodeServices.layer),
          );
          const serverLayer = HttpRouter.serve(
            McpHttpServer.layerMcpTransport(
              McpHttpServer.toolkitRegistration(
                SlowToolkit,
                McpToolAccess.toLayer(SlowToolkit, {
                  slow_ping: McpToolAccess.reads(() =>
                    Effect.gen(function* () {
                      yield* Deferred.succeed(toolStarted, undefined);
                      yield* Deferred.await(releaseTool);
                      return { ok: true };
                    }),
                  ),
                }),
              ),
            ),
            { disableListenLog: true, disableLogger: true },
          ).pipe(
            Layer.provideMerge(httpServerLayer),
            Layer.provide(Layer.succeed(HotSwapMcpDrain.HotSwapMcpDrain, drain)),
            Layer.provide(ServerSettings.layerTest()),
            Layer.provideMerge(registryLayer),
            Layer.provide(NodeServices.layer),
            Layer.provide(Layer.succeed(HostProcess.HomeDirectory, stateDir)),
          );

          yield* Effect.gen(function* () {
            const registry = yield* McpSessionRegistry.McpSessionRegistry;
            const issued = yield* registry.issue({
              threadId: ThreadId.make("thread:drain-e2e"),
              providerInstanceId: ProviderInstanceId.make("antigravity"),
              capabilities: new Set(["orchestration"]),
            });
            const address = rawServer.address();
            if (address === null || typeof address === "string") {
              throw new Error("Expected TCP address");
            }
            const mcpUrl = `http://127.0.0.1:${address.port}${MCP_HTTP_PATH}`;

            const statelessMeta = {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": {},
              "io.modelcontextprotocol/clientInfo": {
                name: "antigravity-client",
                version: "1.6.1",
              },
            };

            // 1. Open a live 2026-07-28 POST /mcp subscriptions/listen stream.
            const listenRes = yield* Effect.promise(() =>
              fetch(mcpUrl, {
                method: "POST",
                headers: {
                  authorization: issued.config.authorizationHeader,
                  "content-type": "application/json",
                  accept: "application/json, text/event-stream",
                  "mcp-protocol-version": "2026-07-28",
                  "mcp-method": "subscriptions/listen",
                },
                body: JSON.stringify({
                  jsonrpc: "2.0",
                  id: 1,
                  method: "subscriptions/listen",
                  params: { _meta: statelessMeta },
                }),
              }),
            );
            expect(listenRes.status).toBe(200);
            expect(listenRes.headers.get("content-type")).toContain("text/event-stream");
            const listenFiber = yield* Effect.forkChild(Effect.promise(() => listenRes.text()));

            // Once subscriptions/listen is open, it must NOT hold a drain lease.
            expect(drain.inFlightCount()).toBe(0);

            // 2. Start an in-flight tools/call alongside the open subscriptions/listen stream.
            const toolCallFiber = yield* Effect.forkChild(
              Effect.promise(() =>
                fetch(mcpUrl, {
                  method: "POST",
                  headers: {
                    authorization: issued.config.authorizationHeader,
                    "content-type": "application/json",
                    accept: "application/json, text/event-stream",
                    "mcp-protocol-version": "2026-07-28",
                    "mcp-method": "tools/call",
                    "mcp-name": "slow_ping",
                  },
                  body: JSON.stringify({
                    jsonrpc: "2.0",
                    id: 2,
                    method: "tools/call",
                    params: { name: "slow_ping", arguments: {}, _meta: statelessMeta },
                  }),
                }).then(async (res) => ({ status: res.status, text: await res.text() })),
              ),
            );
            yield* Deferred.await(toolStarted);
            expect(drain.inFlightCount()).toBeGreaterThan(0);

            // 3. Trigger drain: subscriptions/listen closes immediately, new POST gets 503 draining,
            //    and drain completes cleanly as soon as the in-flight tools/call finishes.
            const drainFiber = yield* Effect.forkChild(drain.beginDrain({ timeoutMs: 5_000 }));
            yield* Fiber.join(listenFiber);

            const rejected = yield* Effect.promise(() =>
              fetch(mcpUrl, {
                method: "POST",
                headers: {
                  authorization: issued.config.authorizationHeader,
                  "content-type": "application/json",
                  accept: "application/json, text/event-stream",
                  "mcp-protocol-version": "2026-07-28",
                  "mcp-method": "tools/call",
                  "mcp-name": "slow_ping",
                },
                body: JSON.stringify({
                  jsonrpc: "2.0",
                  id: 3,
                  method: "tools/call",
                  params: { name: "slow_ping", arguments: {}, _meta: statelessMeta },
                }),
              }),
            );
            expect(rejected.status).toBe(503);
            expect(rejected.headers.get(HotSwapMcpDrain.HOT_SWAP_MCP_DRAIN_HEADER)).toBe("1");

            yield* Deferred.succeed(releaseTool, undefined);
            const toolResult = yield* Fiber.join(toolCallFiber);
            expect(toolResult.status).toBe(200);
            expect(toolResult.text).toContain('"ok":true');
            expect(yield* Fiber.join(drainFiber)).toEqual({ drained: true, remaining: 0 });
          }).pipe(Effect.provide(serverLayer), Effect.scoped);
        } finally {
          NodeFS.rmSync(stateDir, { recursive: true, force: true });
        }
      }),
  );
});

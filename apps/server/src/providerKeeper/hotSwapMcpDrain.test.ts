import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { HttpBody, HttpServerResponse } from "effect/http";
import { describe, expect } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import { MCP_HTTP_PATH } from "../httpCors.ts";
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
        HotSwapMcpDrain.trackMcpRequest(
          drain,
          { method: "POST", headers: {} },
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
        Effect.succeed(HttpServerResponse.jsonUnsafe({ ok: true })),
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

  it.effect("tracks streaming POST responses until completion and interrupts events/stream on drain", () =>
    Effect.gen(function* () {
      const drain = yield* HotSwapMcpDrain.make();
      const releaseStream = yield* Deferred.make<void>();
      const postResponse = yield* HotSwapMcpDrain.trackMcpRequest(
        drain,
        { method: "POST", headers: {} },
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
        Effect.succeed(
          HttpServerResponse.raw(null).pipe(
            HttpServerResponse.setBody(
              HttpBody.stream(Stream.never, "text/event-stream"),
            ),
          ),
        ),
      );
      // Only the tool POST holds a drain lease; events/stream does not.
      expect(drain.inFlightCount()).toBe(1);

      const sseDone = yield* Effect.forkChild(
        sseResponse.body._tag === "Stream"
          ? Stream.runDrain(sseResponse.body.stream)
          : Effect.void,
      );
      const postDone = yield* Effect.forkChild(
        postResponse.body._tag === "Stream"
          ? Stream.runDrain(postResponse.body.stream)
          : Effect.void,
      );

      const draining = yield* Effect.forkChild(drain.beginDrain({ timeoutMs: 30_000 }));
      yield* Effect.yieldNow;
      // events/stream closes immediately when drain begins.
      yield* Fiber.join(sseDone);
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
          let releaseSlow!: () => void;
          const slowStarted = new Promise<void>((resolve) => {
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
                  resolve();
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
            void listenServer(server).then(async (port) => {
              const slowFetch = fetch(`http://127.0.0.1:${port}${MCP_HTTP_PATH}`, {
                method: "POST",
                body: "{}",
              });
              await slowStarted;
              const drainPromise = requestDrainSocket(
                HotSwapMcpDrain.drainSocketPath(stateDir, process.pid),
              );
              // Wait until drain has started on the server, then confirm a new call gets 503.
              while (!drain.isDraining()) {
                await new Promise((r) => setTimeout(r, 5));
              }
              const rejected = await fetch(`http://127.0.0.1:${port}${MCP_HTTP_PATH}`, {
                method: "POST",
                body: "{}",
              });
              expect(rejected.status).toBe(503);
              expect(rejected.headers.get(HotSwapMcpDrain.HOT_SWAP_MCP_DRAIN_HEADER)).toBe("1");

              releaseSlow();
              const slowResponse = await slowFetch;
              expect(slowResponse.status).toBe(200);
              expect(await slowResponse.json()).toEqual({ ok: true });
              expect(JSON.parse(await drainPromise)).toEqual({ drained: true, remaining: 0 });
              await closeServer(server);
            });
          });
          yield* Effect.promise(() => slowStarted);
          // Wait until drain completes and closes the HTTP server.
          while (!drain.isDraining() || drain.inFlightCount() > 0) {
            yield* Effect.sleep("10 millis");
          }
        }).pipe(
          Effect.provide(HotSwapMcpDrain.layer.pipe(Layer.provide(configLayer))),
          Effect.scoped,
        );
      } finally {
        NodeFS.rmSync(stateDir, { recursive: true, force: true });
      }
    }),
  );
});

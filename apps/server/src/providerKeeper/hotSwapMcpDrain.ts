// oxlint-disable effecttsgo/node-builtin-import -- Local Unix socket coordinates pre-SIGTERM drain with the desktop fork installer.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type * as NodeHttp from "node:http";

import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { HttpBody, HttpServerResponse } from "effect/http";

import * as ServerConfig from "../config.ts";
import { MCP_HTTP_PATH } from "../httpCors.ts";

export const HOT_SWAP_MCP_DRAIN_HEADER = "x-t3-mcp-draining";
export const DEFAULT_HOT_SWAP_MCP_DRAIN_TIMEOUT_MS = 30_000;

// macOS sun_path holds 104 bytes; deep worktree state dirs would not fit.
const MAX_SOCKET_PATH = 100;
const MCP_GATEWAY_PREFIX = `${MCP_HTTP_PATH}/up/`;

export interface HotSwapMcpDrainResult {
  readonly drained: boolean;
  readonly remaining: number;
}

export interface HotSwapMcpDrainShape {
  readonly isDraining: () => boolean;
  readonly awaitDraining: Effect.Effect<void>;
  readonly inFlightCount: () => number;
  readonly enter: () => (() => void) | undefined;
  readonly releaseObserved: (source: unknown) => void;
  readonly beginDrain: (options?: {
    readonly timeoutMs?: number;
  }) => Effect.Effect<HotSwapMcpDrainResult>;
  readonly observeHttpServer: <T extends NodeHttp.Server>(server: T) => T;
}

export class HotSwapMcpDrain extends Context.Service<HotSwapMcpDrain, HotSwapMcpDrainShape>()(
  "t3/providerKeeper/hotSwapMcpDrain",
) {}

export const drainSocketPath = (stateDir: string, pid: number): string => {
  const name = `drain-${pid}.sock`;
  const inState = NodePath.join(stateDir, "provider-keeper", name);
  if (Buffer.byteLength(inState) <= MAX_SOCKET_PATH) return inState;
  const hash = NodeCrypto.createHash("sha256").update(stateDir).digest("hex").slice(0, 16);
  const inTmp = NodePath.join(NodeOS.tmpdir(), `t3-drain-${hash}-${pid}.sock`);
  if (Buffer.byteLength(inTmp) <= MAX_SOCKET_PATH) return inTmp;
  return NodePath.join("/tmp", `t3-d-${hash}-${pid}.sock`);
};

export const mcpDrainingResponse = (): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.jsonUnsafe(
    {
      status: "draining",
      message:
        "T3 Code is restarting for an update. This request was not dispatched. Retry once after reconnecting.",
    },
    {
      status: 503,
      headers: {
        "retry-after": "1",
        connection: "close",
        "cache-control": "no-store",
        [HOT_SWAP_MCP_DRAIN_HEADER]: "1",
      },
    },
  );

// MCP server-push streams stay open for the life of the client session and must not block drain.
const LONG_LIVED_MCP_METHODS = new Set(["events/stream", "subscriptions/listen"]);

export const isLongLivedMcpMethod = (method: unknown): boolean =>
  typeof method === "string" && LONG_LIVED_MCP_METHODS.has(method);

export const isLongLivedMcpRequest = (request: {
  readonly method?: string | undefined;
  readonly headers: Readonly<Record<string, string | ReadonlyArray<string> | undefined>>;
}): boolean => request.method === "GET" || isLongLivedMcpMethod(request.headers["mcp-method"]);

const interruptStreamOnDrain = (
  response: HttpServerResponse.HttpServerResponse,
  drain: HotSwapMcpDrainShape,
): HttpServerResponse.HttpServerResponse => {
  if (response.body._tag !== "Stream") return response;
  return HttpServerResponse.setBody(
    response,
    HttpBody.stream(
      Stream.interruptWhen(response.body.stream, drain.awaitDraining),
      response.body.contentType,
      response.body.contentLength,
    ),
  );
};

export const trackMcpRequest = <E, R>(
  drain: HotSwapMcpDrainShape | undefined,
  request: {
    readonly method?: string | undefined;
    readonly headers: Readonly<Record<string, string | ReadonlyArray<string> | undefined>>;
    readonly source?: unknown;
  },
  run: (controls: {
    readonly markLongLived: () => void;
  }) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
): Effect.Effect<HttpServerResponse.HttpServerResponse, E, R> => {
  if (drain === undefined) return run({ markLongLived: () => {} });
  if (drain.isDraining()) return Effect.succeed(mcpDrainingResponse());
  let longLived = isLongLivedMcpRequest(request);
  if (longLived) {
    drain.releaseObserved(request.source);
    return run({ markLongLived: () => {} }).pipe(
      Effect.map((response) => interruptStreamOnDrain(response, drain)),
    );
  }
  const release = drain.enter();
  if (release === undefined) return Effect.succeed(mcpDrainingResponse());
  let transferred = false;
  const markLongLived = () => {
    if (longLived) return;
    longLived = true;
    drain.releaseObserved(request.source);
    release();
  };
  return run({ markLongLived }).pipe(
    Effect.map((response) => {
      if (longLived) return interruptStreamOnDrain(response, drain);
      if (response.body._tag !== "Stream") return response;
      transferred = true;
      return HttpServerResponse.setBody(
        response,
        HttpBody.stream(
          Stream.ensuring(response.body.stream, Effect.sync(release)),
          response.body.contentType,
          response.body.contentLength,
        ),
      );
    }),
    Effect.onExit(() => (transferred ? Effect.void : Effect.sync(release))),
  );
};

export const make = Effect.fn("HotSwapMcpDrain.make")(function* (options?: {
  readonly defaultTimeoutMs?: number;
}) {
  const defaultTimeoutMs = options?.defaultTimeoutMs ?? DEFAULT_HOT_SWAP_MCP_DRAIN_TIMEOUT_MS;
  const drainingDeferred = yield* Deferred.make<void>();
  let draining = false;
  let inFlight = 0;
  const idleWaiters = new Set<() => void>();
  const observedReleases = new WeakMap<object, () => void>();

  const notifyIdle = () => {
    if (!draining || inFlight > 0) return;
    for (const waiter of idleWaiters) waiter();
    idleWaiters.clear();
  };

  const enter = (): (() => void) | undefined => {
    if (draining) return undefined;
    inFlight += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      inFlight = Math.max(0, inFlight - 1);
      notifyIdle();
    };
  };

  const releaseObserved = (source: unknown): void => {
    if (typeof source !== "object" || source === null) return;
    const release = observedReleases.get(source);
    if (release === undefined) return;
    observedReleases.delete(source);
    release();
  };

  const beginDrain: HotSwapMcpDrainShape["beginDrain"] = Effect.fn("HotSwapMcpDrain.beginDrain")(
    function* (drainOptions) {
      draining = true;
      Deferred.doneUnsafe(drainingDeferred, Exit.void);
      if (inFlight === 0) return { drained: true, remaining: 0 };
      const timeoutMs = Math.max(1, drainOptions?.timeoutMs ?? defaultTimeoutMs);
      yield* Effect.callback<void>((resume) => {
        if (inFlight === 0) {
          resume(Effect.void);
          return;
        }
        const onIdle = () => resume(Effect.void);
        idleWaiters.add(onIdle);
        return Effect.sync(() => {
          idleWaiters.delete(onIdle);
        });
      }).pipe(Effect.timeoutOption(Duration.millis(timeoutMs)));
      return { drained: inFlight === 0, remaining: inFlight };
    },
  );

  const observeHttpServer: HotSwapMcpDrainShape["observeHttpServer"] = (server) => {
    server.on("request", (request, response) => {
      const pathname = request.url?.split("?", 1)[0];
      const isMcp = pathname === MCP_HTTP_PATH || pathname?.startsWith(MCP_GATEWAY_PREFIX) === true;
      if (!isMcp || isLongLivedMcpRequest(request)) return;
      const release = enter();
      if (release === undefined) return;
      observedReleases.set(request, release);
      response.once("close", () => {
        if (observedReleases.get(request) === release) observedReleases.delete(request);
        release();
      });
    });
    return server;
  };

  return {
    isDraining: () => draining,
    awaitDraining: Deferred.await(drainingDeferred),
    inFlightCount: () => inFlight,
    enter,
    releaseObserved,
    beginDrain,
    observeHttpServer,
  } satisfies HotSwapMcpDrainShape;
});

export const layerInMemory = (options?: { readonly defaultTimeoutMs?: number }) =>
  Layer.effect(HotSwapMcpDrain, make(options));

const listenDrainSocket = Effect.fn("HotSwapMcpDrain.listenDrainSocket")(function* (
  socketPath: string,
  service: HotSwapMcpDrainShape,
) {
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
  return yield* Effect.acquireRelease(
    Effect.callback<NodeNet.Server | undefined>((resume) => {
      try {
        NodeFS.mkdirSync(NodePath.dirname(socketPath), { recursive: true, mode: 0o700 });
        NodeFS.rmSync(socketPath, { force: true });
      } catch {
        resume(Effect.undefined);
        return;
      }
      const server = NodeNet.createServer((socket) => {
        socket.on("error", () => {});
        void runPromise(service.beginDrain()).then(
          (result) => {
            if (!socket.destroyed) socket.end(`${JSON.stringify(result)}\n`);
          },
          () => {
            if (!socket.destroyed) socket.end();
          },
        );
      });
      let settled = false;
      const finish = (value: NodeNet.Server | undefined) => {
        if (settled) return;
        settled = true;
        resume(Effect.succeed(value));
      };
      server.once("error", () => {
        server.close();
        finish(undefined);
      });
      server.listen(socketPath, () => {
        try {
          NodeFS.chmodSync(socketPath, 0o600);
        } catch {
          // Directory mode 0o700 already scopes local access.
        }
        server.unref();
        finish(server);
      });
    }),
    (server) =>
      Effect.sync(() => {
        server?.close();
        NodeFS.rmSync(socketPath, { force: true });
      }),
  );
});

export const layer = Layer.effect(
  HotSwapMcpDrain,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const service = yield* make();
    const socketPath = drainSocketPath(config.stateDir, process.pid);
    const server = yield* listenDrainSocket(socketPath, service);
    if (server === undefined) {
      yield* Effect.logWarning("Could not listen on the hot-swap MCP drain socket", {
        socketPath,
      });
    }
    return service;
  }),
);

// These guards run on the raw Node HTTP server before Effect handles requests.
// @effect-diagnostics nodeBuiltinImport:off
import type * as NodeHttp from "node:http";
import type * as NodeStream from "node:stream";
import * as NodeTimers from "node:timers";
import type { DatabaseMigrationProgress, ServerStartupStatus } from "@t3tools/contracts";
import { MCP_HTTP_PATH } from "./httpCors.ts";

export function guardHttpResponseWriteErrors<T extends NodeHttp.Server>(
  server: T,
  onError?: (error: unknown) => void,
): T {
  server.on("request", (_request, response) => {
    response.on("error", (error) => {
      onError?.(error);
    });
  });
  server.on("upgrade", (_request, socket) => {
    socket.on("error", (error) => {
      onError?.(error);
    });
  });
  return server;
}

// cloudflared and Tailscale serve keep an idle connection to this server for 90
// seconds. Node's 5 second default closes it first, so they can send a request
// into a closed connection, and a slow client reconnects in the middle of a connect.
const HTTP_KEEP_ALIVE_TIMEOUT_MS = 95_000;

export function keepIdleConnections<T extends NodeHttp.Server>(server: T): T {
  server.keepAliveTimeout = HTTP_KEEP_ALIVE_TIMEOUT_MS;
  // `close` drops only the connections idle at that moment. One that finishes
  // its responses later would hold shutdown for the whole keep-alive time.
  // `closeIdleConnections` cannot do this: it destroys a socket whose next
  // pipelined response is ended but still has output to send.
  const responsesInFlight = new WeakMap<object, number>();
  server.on("request", (request, response) => {
    const socket = request.socket;
    responsesInFlight.set(socket, (responsesInFlight.get(socket) ?? 0) + 1);
    response.once("close", () => {
      const left = (responsesInFlight.get(socket) ?? 1) - 1;
      responsesInFlight.set(socket, left);
      // Pipelined requests share the socket, so the last response ends it.
      if (left === 0 && !server.listening) socket.end();
    });
  });
  return server;
}

const MAX_PENDING_MCP_REQUESTS = 64;
const MCP_STARTUP_WAIT_MS = 20_000;

/**
 * NodeHttpServer listens before serve() attaches its handlers, so requests in
 * between would hang. Its own pre-listen fallback stays silent while any other
 * request listener exists, so only a listener added after listening takes over.
 */
export function rejectRequestsUntilServing<T extends NodeHttp.Server>(
  server: T,
  migrationProgress: () => DatabaseMigrationProgress | null = () => null,
): T {
  const starting: NodeHttp.RequestListener = (request, response) => {
    const migration = migrationProgress();
    const html = request.headers.accept?.includes("text/html") === true;
    const status: ServerStartupStatus = { status: "starting", migration };
    const message = migration
      ? `Upgrading database (${migration.current} of ${migration.total})`
      : "Starting T3 Code…";
    const body = html
      ? `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="1"><title>Starting T3 Code</title><style>:root{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-content:center;text-align:center;font:16px system-ui}h1{font-size:20px}p{opacity:.7}</style></head><body><h1>${message}</h1><p>The app will open when startup finishes.</p></body></html>`
      : JSON.stringify(status);
    response
      .writeHead(503, {
        "retry-after": "1",
        connection: "close",
        "cache-control": "no-store",
        "content-type": html ? "text/html; charset=utf-8" : "application/json; charset=utf-8",
        "content-security-policy":
          "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
        "x-content-type-options": "nosniff",
      })
      .end(body);
  };
  // Agents held across a restart can send a tool call before serve() attaches. Keep the
  // original stream unread and let the normal route authenticate it once credentials return.
  const pending = new Set<(serve: NodeHttp.RequestListener) => void>();
  const onRequest: NodeHttp.RequestListener = (request, response) => {
    if (
      request.method !== "POST" ||
      request.url?.split("?", 1)[0] !== MCP_HTTP_PATH ||
      !request.headers.authorization ||
      request.headers.origin !== undefined ||
      pending.size >= MAX_PENDING_MCP_REQUESTS
    ) {
      return starting(request, response);
    }
    const release = () => {
      NodeTimers.clearTimeout(timer);
      response.off("close", release);
      pending.delete(resume);
    };
    const resume = (serve: NodeHttp.RequestListener) => {
      release();
      if (!response.destroyed && !request.socket.destroyed) serve(request, response);
    };
    // @effect-diagnostics-next-line globalTimers:off -- The raw listener runs outside the Effect HTTP runtime.
    const timer = NodeTimers.setTimeout(() => resume(starting), MCP_STARTUP_WAIT_MS).unref();
    pending.add(resume);
    response.once("close", release);
  };
  const rejectUpgrade = (_request: NodeHttp.IncomingMessage, socket: NodeStream.Duplex) => {
    socket.end(
      "HTTP/1.1 503 Service Unavailable\r\nRetry-After: 1\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
    );
  };
  server.on("request", onRequest);
  server.on("upgrade", rejectUpgrade);
  // Node emits newListener before adding the handler, making the handoff synchronous.
  server.on("newListener", function onNewListener(event, listener) {
    if (!server.listening) return;
    if (event === "request") {
      server.off("request", onRequest);
      for (const resume of pending) resume(listener);
    }
    if (event === "upgrade") server.off("upgrade", rejectUpgrade);
    if (
      !server.listeners("request").includes(onRequest) &&
      !server.listeners("upgrade").includes(rejectUpgrade)
    ) {
      server.off("newListener", onNewListener);
    }
  });
  return server;
}

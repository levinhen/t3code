// Relay JSON-RPC verbatim; schema decoding would reject foreign payloads.
// oxlint-disable effecttsgo/global-json-in-effect
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { discardResponseBody, responsePayloads } from "@t3tools/shared/mcpResponsePayloads";

import {
  MCP_TOOL_EXPOSURE_HEADER,
  type McpToolExposureMode,
  parseMcpToolExposureMode,
} from "@t3tools/provider-core/server/mcpSession";
import { HOT_SWAP_MCP_DRAIN_HEADER } from "../providerKeeper/hotSwapMcpDrain.ts";

/** ACP mandates stdio MCP support; HTTP/SSE support varies. */

const JsonRpcError = Schema.Struct({ code: Schema.Number, message: Schema.String });

export class AcpMcpBridgeError extends Schema.TaggedError<AcpMcpBridgeError>()(
  "AcpMcpBridgeError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
    /** The JSON-RPC error the server answered with, when it answered. */
    rpcError: Schema.optional(JsonRpcError),
  },
) {}

const decodeRpcError = Schema.decodeUnknownOption(JsonRpcError);

// Effect rejects unknown sessions before dispatch with JSON-RPC Invalid Request. An empty
// 404 can also mean the session ended while a tool was running, so never replay that one.
const isSessionRejection = Schema.is(
  Schema.Struct({
    jsonrpc: Schema.Literal("2.0"),
    id: Schema.Union([Schema.Number, Schema.String]),
    error: Schema.Struct({ code: Schema.Literal(-32600) }),
  }),
);

const requireOk = Effect.fnUntraced(function* (response: Response) {
  if (response.ok) return;
  yield* discardResponseBody(response);
  return yield* new AcpMcpBridgeError({
    message: `T3 Code MCP endpoint responded with HTTP ${response.status}.`,
  });
});

const isAcpMcpBridgeError = Schema.is(AcpMcpBridgeError);

const PRE_DISPATCH_RETRY_MAX_WAIT_MS = 35_000;
const PRE_DISPATCH_RETRY_DELAYS_MS = [150, 300, 500, 1_000] as const;

const hasErrnoCode = (value: unknown, code: string, depth = 0): boolean => {
  if (depth > 5 || typeof value !== "object" || value === null) return false;
  if ("code" in value && value.code === code) return true;
  if ("errors" in value && Array.isArray(value.errors)) {
    if (value.errors.some((entry) => hasErrnoCode(entry, code, depth + 1))) return true;
  }
  return "cause" in value ? hasErrnoCode(value.cause, code, depth + 1) : false;
};

const isRestartStatusPayload = Schema.is(
  Schema.Struct({ status: Schema.Literals(["starting", "draining"]) }),
);

// Only retry responses/errors guaranteed to happen before the server dispatched the MCP call.
const isPreDispatchRestartResponse = Effect.fnUntraced(function* (response: Response) {
  if (response.status !== 503) return false;
  if (response.headers.get(HOT_SWAP_MCP_DRAIN_HEADER) === "1") {
    yield* discardResponseBody(response);
    return true;
  }
  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("application/json")) return false;
  const payload = yield* Effect.tryPromise({
    try: () => response.clone().json(),
    catch: () => undefined,
  }).pipe(Effect.orElseSucceed(() => undefined));
  if (!isRestartStatusPayload(payload)) return false;
  yield* discardResponseBody(response);
  return true;
});

const fetchWithPreDispatchRetry = Effect.fn("AcpMcpStdioBridge.fetchWithPreDispatchRetry")(
  function* (
    runFetch: (signal: AbortSignal) => Promise<Response>,
    retryOptions?: { readonly maxWaitMs?: number; readonly retryDelaysMs?: ReadonlyArray<number> },
  ): Effect.fn.Return<Response, AcpMcpBridgeError> {
    const maxWaitMs = retryOptions?.maxWaitMs ?? PRE_DISPATCH_RETRY_MAX_WAIT_MS;
    const delays = retryOptions?.retryDelaysMs ?? PRE_DISPATCH_RETRY_DELAYS_MS;
    const startedAt = yield* Clock.currentTimeMillis;
    let attempt = 0;
    while (true) {
      const outcome = yield* Effect.result(
        Effect.tryPromise({
          try: runFetch,
          catch: bridgeError,
        }),
      );
      const elapsed = (yield* Clock.currentTimeMillis) - startedAt;
      const delayMs = delays[Math.min(attempt, delays.length - 1)] ?? 1_000;
      if (Result.isFailure(outcome)) {
        if (!hasErrnoCode(outcome.failure.cause, "ECONNREFUSED") || elapsed >= maxWaitMs) {
          return yield* outcome.failure;
        }
      } else if (!(yield* isPreDispatchRestartResponse(outcome.success))) {
        return outcome.success;
      } else if (elapsed >= maxWaitMs) {
        return yield* new AcpMcpBridgeError({
          message:
            "T3 Code MCP is restarting (HTTP 503). This request was not dispatched. Retry once after reconnecting.",
        });
      }
      attempt += 1;
      yield* Effect.sleep(Duration.millis(Math.min(delayMs, Math.max(1, maxWaitMs - elapsed))));
    }
  },
);

const bridgeError = (cause: unknown): AcpMcpBridgeError =>
  isAcpMcpBridgeError(cause)
    ? cause
    : new AcpMcpBridgeError({
        message: cause instanceof Error ? cause.message : String(cause),
        cause,
      });

const decodeJsonLine = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

interface JsonRpcEnvelope {
  readonly id?: unknown;
  readonly method?: unknown;
  readonly params?: unknown;
  readonly error?: unknown;
  readonly result?: unknown;
}

const MCP_PROTOCOL_VERSION = "2025-06-18";

export interface AcpMcpStdioBridgeOptions {
  readonly endpoint: string;
  readonly authorization: string;
  readonly toolExposure?: McpToolExposureMode | undefined;
  readonly input: NodeJS.ReadableStream;
  readonly output: { write(chunk: string): unknown };
  readonly fetchImplementation?: (url: string, init?: RequestInit) => Promise<Response>;
  readonly preDispatchRetryMaxWaitMs?: number;
  readonly preDispatchRetryDelaysMs?: ReadonlyArray<number>;
}

function asEnvelope(value: unknown): JsonRpcEnvelope | null {
  return typeof value === "object" && value !== null ? (value as JsonRpcEnvelope) : null;
}

function protocolVersionOf(entry: unknown): string | null {
  const result = asEnvelope(entry)?.result;
  const version =
    typeof result === "object" && result !== null
      ? (result as { readonly protocolVersion?: unknown }).protocolVersion
      : undefined;
  return typeof version === "string" && version.length > 0 ? version : null;
}

/** 2026-07-28 requests name their protocol in `_meta` instead of negotiating it with `initialize`. */
function protocolVersionClaimOf(envelope: JsonRpcEnvelope): string | null {
  const params = envelope.params;
  const meta =
    typeof params === "object" && params !== null
      ? (params as { readonly _meta?: unknown })._meta
      : undefined;
  const version =
    typeof meta === "object" && meta !== null
      ? (meta as Record<string, unknown>)["io.modelcontextprotocol/protocolVersion"]
      : undefined;
  return typeof version === "string" && version.length > 0 ? version : null;
}

const BASE64_HEADER_PREFIX = "=?base64?";
const BASE64_HEADER_SUFFIX = "?=";

// https://modelcontextprotocol.io/specification/2026-07-28/basic/transports#custom-headers-from-tool-parameters
const routingHeaderValue = (value: string) =>
  /^[\x20-\x7e]*$/.test(value) &&
  value.trim() === value &&
  !(value.startsWith(BASE64_HEADER_PREFIX) && value.endsWith(BASE64_HEADER_SUFFIX))
    ? value
    : `${BASE64_HEADER_PREFIX}${Buffer.from(value, "utf8").toString("base64")}${BASE64_HEADER_SUFFIX}`;

/** The 2026-07-28 transport requires `Mcp-Method`, and `Mcp-Name` for named targets. */
function routingHeadersOf(envelope: JsonRpcEnvelope): Record<string, string> {
  const method = envelope.method;
  if (typeof method !== "string") return {};
  const params = envelope.params;
  const target =
    typeof params === "object" && params !== null
      ? (params as Record<string, unknown>)[method === "resources/read" ? "uri" : "name"]
      : undefined;
  const named = method === "tools/call" || method === "prompts/get" || method === "resources/read";
  return named && typeof target === "string"
    ? { "mcp-method": method, "mcp-name": routingHeaderValue(target) }
    : { "mcp-method": method };
}

function replyToServerRequest(envelope: JsonRpcEnvelope): unknown {
  return envelope.method === "ping"
    ? { jsonrpc: "2.0", id: envelope.id, result: {} }
    : { jsonrpc: "2.0", id: envelope.id, error: { code: -32601, message: "Method not found" } };
}

export interface McpToolSessionOptions {
  readonly endpoint: string;
  readonly authorization: string;
  readonly clientName: string;
  readonly fetchImplementation?: (url: string, init?: RequestInit) => Promise<Response>;
  readonly preDispatchRetryMaxWaitMs?: number;
  readonly preDispatchRetryDelaysMs?: ReadonlyArray<number>;
}

export interface McpToolSession {
  /** Resolves to the JSON-RPC `result` of `tools/call`, a `CallToolResult`. */
  readonly call: (
    tool: string,
    args: Readonly<Record<string, unknown>>,
  ) => Effect.Effect<unknown, AcpMcpBridgeError>;
}

/**
 * One initialized MCP session over T3 Code's HTTP endpoint, terminated when
 * the scope closes. Used by the ACP terminal fallback and `t3 thread`.
 */
export const mcpToolSession = (
  options: McpToolSessionOptions,
): Effect.Effect<McpToolSession, AcpMcpBridgeError, Scope.Scope> => {
  const fetchImplementation = options.fetchImplementation ?? fetch;
  let sessionId: string | null = null;
  let protocolVersion: string | null = null;
  let nextId = 0;

  const headers = () => ({
    accept: "application/json, text/event-stream",
    authorization: options.authorization,
    ...(sessionId === null ? {} : { "mcp-session-id": sessionId }),
    ...(protocolVersion === null ? {} : { "mcp-protocol-version": protocolVersion }),
  });

  const retryOptions = {
    ...(options.preDispatchRetryMaxWaitMs === undefined
      ? {}
      : { maxWaitMs: options.preDispatchRetryMaxWaitMs }),
    ...(options.preDispatchRetryDelaysMs === undefined
      ? {}
      : { retryDelaysMs: options.preDispatchRetryDelaysMs }),
  };

  const send = Effect.fn("AcpMcpStdioBridge.send")(function* (
    message: unknown,
  ): Effect.fn.Return<ReadonlyArray<unknown>, AcpMcpBridgeError> {
    const response = yield* fetchWithPreDispatchRetry(
      (signal) =>
        fetchImplementation(options.endpoint, {
          method: "POST",
          headers: { "content-type": "application/json", ...headers() },
          body: JSON.stringify(message),
          signal,
        }),
      retryOptions,
    );
    sessionId = response.headers.get("mcp-session-id") ?? sessionId;
    yield* requireOk(response);
    const payloads: Array<unknown> = [];
    yield* Stream.runForEach(responsePayloads(response, bridgeError), (payload) => {
      protocolVersion = protocolVersionOf(payload) ?? protocolVersion;
      const envelope = asEnvelope(payload);
      if (envelope?.id !== undefined && typeof envelope.method === "string") {
        return send(replyToServerRequest(envelope)).pipe(Effect.asVoid);
      }
      payloads.push(payload);
      return Effect.void;
    });
    return payloads;
  });

  const request = Effect.fn("AcpMcpStdioBridge.request")(function* (
    method: string,
    params: unknown,
  ): Effect.fn.Return<JsonRpcEnvelope, AcpMcpBridgeError> {
    const id = `t3-cli-${nextId++}`;
    const responses = yield* send({ jsonrpc: "2.0", id, method, params });
    const envelope = asEnvelope(responses.find((entry) => asEnvelope(entry)?.id === id));
    if (envelope === null || envelope.error !== undefined) {
      const rpcError = Option.getOrUndefined(decodeRpcError(envelope?.error));
      return yield* new AcpMcpBridgeError({
        message: `T3 Code MCP ${method} failed${envelope?.error === undefined ? "." : `: ${JSON.stringify(envelope.error)}`}`,
        ...(rpcError === undefined ? {} : { rpcError }),
      });
    }
    return envelope;
  });

  const terminate = Effect.suspend(() =>
    sessionId === null
      ? Effect.void
      : Effect.tryPromise({
          try: () =>
            fetchImplementation(options.endpoint, { method: "DELETE", headers: headers() }),
          catch: bridgeError,
        }).pipe(Effect.flatMap(discardResponseBody), Effect.ignore),
  );

  // Registered before the handshake so a session the server opened is ended
  // even when the handshake fails, and the handshake stays interruptible.
  return Effect.gen(function* () {
    yield* Effect.addFinalizer(() => terminate);
    yield* request("initialize", {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: options.clientName, version: "0.0.0" },
    });
    yield* send({ jsonrpc: "2.0", method: "notifications/initialized" });
    return {
      call: (tool, args) =>
        request("tools/call", { name: tool, arguments: args }).pipe(
          Effect.map((envelope) => envelope.result),
        ),
    } satisfies McpToolSession;
  });
};

/**
 * This is the terminal fallback for ACP agents that accept `mcpServers` in
 * `session/new` but fail to expose those tools to their model. Compliant ACP
 * agents continue to use the stdio bridge above.
 */
function callAcpMcpTool(options: {
  readonly endpoint: string;
  readonly authorization: string;
  readonly tool: string;
  readonly arguments: Readonly<Record<string, unknown>>;
}): Effect.Effect<unknown, AcpMcpBridgeError> {
  return mcpToolSession({ ...options, clientName: "t3-code-acp-cli" }).pipe(
    Effect.flatMap((session) => session.call(options.tool, options.arguments)),
    Effect.scoped,
  );
}

export function runAcpMcpStdioBridge(options: AcpMcpStdioBridgeOptions): Effect.Effect<void> {
  const fetchImplementation = options.fetchImplementation ?? fetch;
  return Effect.gen(function* () {
    let sessionId: string | null = null;
    let protocolVersion: string | null = null;
    let handshake: { line: string; id: unknown } | undefined;
    const reconnect = yield* Semaphore.make(1);
    let sessionGeneration = 0;
    const running = new Set<Fiber.Fiber<void>>();
    // 2026-07-28 cancels a request by closing its HTTP stream; the server ignores `notifications/cancelled`.
    const sessionless = new Map<unknown, Fiber.Fiber<void>>();

    const writeMessage = (message: unknown): Effect.Effect<void> =>
      Effect.sync(() => {
        options.output.write(`${JSON.stringify(message)}\n`);
      });

    const handleServerPayload = Effect.fn("AcpMcpStdioBridge.handleServerPayload")(function* (
      payload: unknown,
      requestGeneration: number,
    ): Effect.fn.Return<void> {
      for (const entry of Array.isArray(payload) ? payload : [payload]) {
        if (requestGeneration === sessionGeneration) {
          protocolVersion = protocolVersionOf(entry) ?? protocolVersion;
        }
        yield* writeMessage(entry);
      }
    });

    const respondWithError = (
      requestId: unknown,
      message: string,
      code = -32603,
    ): Effect.Effect<void> =>
      writeMessage({
        jsonrpc: "2.0",
        id: requestId ?? null,
        error: { code, message },
      });

    const retryOptions = {
      ...(options.preDispatchRetryMaxWaitMs === undefined
        ? {}
        : { maxWaitMs: options.preDispatchRetryMaxWaitMs }),
      ...(options.preDispatchRetryDelaysMs === undefined
        ? {}
        : { retryDelaysMs: options.preDispatchRetryDelaysMs }),
    };

    const post = (
      line: string,
      session: string | null,
      version: string | null,
      envelope: JsonRpcEnvelope,
    ) =>
      fetchWithPreDispatchRetry(
        (signal) =>
          fetchImplementation(options.endpoint, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
              authorization: options.authorization,
              ...(options.toolExposure === undefined
                ? {}
                : { [MCP_TOOL_EXPOSURE_HEADER]: options.toolExposure }),
              ...(session === null ? {} : { "mcp-session-id": session }),
              ...(version === null ? {} : { "mcp-protocol-version": version }),
              ...routingHeadersOf(envelope),
            },
            body: line,
            signal,
          }),
        retryOptions,
      );

    const renew = Effect.fn("AcpMcpStdioBridge.renew")(function* (stale: string) {
      if (sessionId !== stale || !handshake) return;
      const initialize = handshake;
      const response = yield* post(initialize.line, null, null, { method: "initialize" });
      yield* requireOk(response);
      const next = response.headers.get("mcp-session-id");
      const reply = yield* responsePayloads(response, bridgeError).pipe(
        Stream.filter((entry) => asEnvelope(entry)?.id === initialize.id),
        Stream.runHead,
      );
      const version = protocolVersionOf(Option.getOrUndefined(reply));
      if (!next || !version || version !== protocolVersion) {
        return yield* new AcpMcpBridgeError({
          message: "T3 Code MCP could not restore the session.",
        });
      }
      const initialized = yield* post(
        JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
        next,
        version,
        { method: "notifications/initialized" },
      );
      yield* requireOk(initialized);
      yield* discardResponseBody(initialized);
      sessionId = next;
    }, reconnect.withPermit);

    const forward: (line: string, envelope: JsonRpcEnvelope) => Effect.Effect<void> = Effect.fn(
      "AcpMcpStdioBridge.forward",
    )(
      function* (line: string, envelope: JsonRpcEnvelope) {
        const initializing = envelope.method === "initialize";
        // Re-initializing starts a new session; MCP rejects initialize carrying a prior session id.
        if (initializing) {
          sessionGeneration += 1;
          sessionId = null;
          protocolVersion = null;
        }
        const requestGeneration = sessionGeneration;
        const claimedVersion = protocolVersionClaimOf(envelope);
        const sent = sessionId;
        let response = yield* post(line, sent, claimedVersion ?? protocolVersion, envelope);
        if (
          response.status === 404 &&
          sent &&
          handshake &&
          typeof envelope.method === "string" &&
          envelope.id !== undefined
        ) {
          const rejected = yield* Effect.tryPromise({
            try: () => response.json(),
            catch: bridgeError,
          }).pipe(Effect.orElseSucceed(() => undefined));
          if (isSessionRejection(rejected) && rejected.id === envelope.id) {
            yield* renew(sent);
            response = yield* post(line, sessionId, claimedVersion ?? protocolVersion, envelope);
          }
        }
        yield* requireOk(response);
        if (initializing && requestGeneration === sessionGeneration) {
          handshake = { line, id: envelope.id };
          sessionId = response.headers.get("mcp-session-id");
        }
        yield* Stream.runForEach(responsePayloads(response, bridgeError), (payload) =>
          handleServerPayload(payload, requestGeneration),
        );
      },
      (effect, _line, envelope) =>
        effect.pipe(
          Effect.catchCause((cause) => {
            if (envelope.id === undefined || Cause.hasInterruptsOnly(cause)) return Effect.void;
            const error = Cause.squash(cause);
            return respondWithError(
              envelope.id,
              `T3 Code MCP bridge request failed: ${error instanceof Error ? error.message : String(error)}`,
            );
          }),
        ),
    );

    // Order only session establishment; SSE responses must bypass it to avoid deadlock. Calls remain concurrent after initialization.
    let sessionBarrier: Effect.Effect<void> = Effect.void;
    let sessionBarrierPending = false;

    const launch = Effect.fn("AcpMcpStdioBridge.launch")(function* (
      task: Effect.Effect<void>,
      sessionlessId?: unknown,
    ): Effect.fn.Return<void> {
      const fiber = yield* Effect.forkChild(task);
      running.add(fiber);
      if (sessionlessId !== undefined) sessionless.set(sessionlessId, fiber);
      yield* Effect.forkChild(
        Fiber.await(fiber).pipe(
          Effect.andThen(
            Effect.sync(() => {
              running.delete(fiber);
              if (sessionless.get(sessionlessId) === fiber) sessionless.delete(sessionlessId);
            }),
          ),
        ),
      );
    });

    const dispatch = Effect.fn("AcpMcpStdioBridge.dispatch")(function* (
      line: string,
    ): Effect.fn.Return<void> {
      if (line.trim().length === 0) return;
      const parsed = decodeJsonLine(line);
      if (Option.isNone(parsed)) {
        return yield* respondWithError(null, "Parse error", -32700);
      }
      const envelope = asEnvelope(parsed.value);
      if (envelope === null) return;
      const isResponse = envelope.id !== undefined && ("result" in envelope || "error" in envelope);
      const isSessionHandshake =
        envelope.method === "initialize" || envelope.method === "notifications/initialized";
      if (isResponse) {
        return yield* launch(forward(line, envelope));
      }
      if (isSessionHandshake) {
        const prior = sessionBarrier;
        const fiber = yield* Effect.forkChild(prior.pipe(Effect.andThen(forward(line, envelope))));
        running.add(fiber);
        const barrier = Fiber.await(fiber).pipe(Effect.asVoid);
        sessionBarrier = barrier;
        sessionBarrierPending = true;
        yield* Effect.forkChild(
          Fiber.await(fiber).pipe(
            Effect.andThen(
              Effect.sync(() => {
                running.delete(fiber);
                if (sessionBarrier === barrier) sessionBarrierPending = false;
              }),
            ),
          ),
        );
        return;
      }
      if (envelope.method === "notifications/cancelled") {
        const params = envelope.params;
        const cancelled = sessionless.get(
          typeof params === "object" && params !== null
            ? (params as { readonly requestId?: unknown }).requestId
            : undefined,
        );
        if (cancelled !== undefined) return yield* Fiber.interrupt(cancelled);
      }
      const task = sessionBarrierPending
        ? sessionBarrier.pipe(Effect.andThen(forward(line, envelope)))
        : forward(line, envelope);
      return yield* launch(
        task,
        protocolVersionClaimOf(envelope) === null ? undefined : envelope.id,
      );
    });

    // node:readline also splits on U+2028/U+2029, which JSON.stringify leaves raw inside strings.
    yield* Stream.fromAsyncIterable(options.input, bridgeError).pipe(
      Stream.map((chunk) => (typeof chunk === "string" ? Buffer.from(chunk) : chunk)),
      Stream.decodeText(),
      Stream.splitLines,
      Stream.runForEach(dispatch),
      Effect.ignoreCause,
    );
    yield* Fiber.awaitAll(running);
  });
}

async function readStdin(): Promise<string> {
  const chunks: Array<Buffer> = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Avoid heavy imports on the ACP first-message path. */
export async function runAcpMcpCliFastPath(
  command: "acp-mcp-bridge" | "acp-mcp-call",
  args: ReadonlyArray<string>,
): Promise<void> {
  const endpoint = process.env.T3_ACP_MCP_ENDPOINT;
  const authorization = process.env.T3_ACP_MCP_AUTHORIZATION;
  if (endpoint === undefined || authorization === undefined) {
    process.stderr.write(`${command} requires T3_ACP_MCP_ENDPOINT and T3_ACP_MCP_AUTHORIZATION.\n`);
    process.exitCode = 2;
    return;
  }
  if (command === "acp-mcp-bridge") {
    const toolExposure = parseMcpToolExposureMode(process.env.T3_ACP_MCP_TOOL_EXPOSURE);
    await Effect.runPromise(
      runAcpMcpStdioBridge({
        endpoint,
        authorization,
        ...(toolExposure === undefined ? {} : { toolExposure }),
        input: process.stdin,
        output: process.stdout,
      }),
    );
    return;
  }
  const [tool, argumentsArg] = args;
  if (tool === undefined || argumentsArg === undefined) {
    process.stderr.write(
      "acp-mcp-call requires <tool> and <arguments-json>, or - to read it from stdin.\n",
    );
    process.exitCode = 2;
    return;
  }
  // Windows PowerShell 5.1 strips the quotes from JSON passed as an argument; stdin keeps them.
  const argumentsJson = argumentsArg === "-" ? await readStdin() : argumentsArg;
  let parsed: unknown;
  try {
    parsed = JSON.parse(argumentsJson);
  } catch {
    process.stderr.write("acp-mcp-call arguments must be valid JSON.\n");
    process.exitCode = 2;
    return;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    process.stderr.write("acp-mcp-call arguments must be a JSON object.\n");
    process.exitCode = 2;
    return;
  }
  const outcome = await Effect.runPromise(
    Effect.result(
      callAcpMcpTool({
        endpoint,
        authorization,
        tool,
        arguments: parsed as Record<string, unknown>,
      }),
    ),
  );
  // Agents often pipe or truncate terminal output, so a failure is one line, never a stack.
  if (Result.isFailure(outcome)) {
    const { rpcError, message } = outcome.failure;
    // Effect's MCP server words an unknown or hidden tool exactly this way.
    const missing = rpcError?.code === -32602 && rpcError.message === `Tool '${tool}' not found`;
    process.stderr.write(
      missing
        ? `acp-mcp-call: Tool '${tool}' not found. This command reaches only T3 Code's own tools; tools of other MCP servers are not served here.\n`
        : `acp-mcp-call ${tool} failed: ${message.replaceAll(/\s*\n\s*/g, " ")}\n`,
    );
    process.exitCode = 1;
    return;
  }
  let result = outcome.success;
  // Terminal callers see both fields, unlike native MCP clients that choose one.
  if (
    typeof result === "object" &&
    result !== null &&
    "structuredContent" in result &&
    result.structuredContent !== undefined &&
    "content" in result &&
    Array.isArray(result.content)
  ) {
    const encoded = JSON.stringify(result.structuredContent);
    result = {
      ...result,
      content: result.content.filter(
        (part: unknown) =>
          !(
            typeof part === "object" &&
            part !== null &&
            "type" in part &&
            part.type === "text" &&
            "text" in part &&
            part.text === encoded
          ),
      ),
    };
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

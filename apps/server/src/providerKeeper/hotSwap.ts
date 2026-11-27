// @effect-diagnostics nodeBuiltinImport:off - a one-shot private file between two server processes.
import * as NodeFS from "node:fs";

import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import { ASSISTANT_IDLE_FLUSH_MS } from "../orchestration-v2/assistantStreaming.ts";
import * as ProviderKeeper from "./ProviderKeeper.ts";

// Long enough for a slow restart, short enough that a stale file never revives old tokens.
const CREDENTIALS_TTL_MS = 15 * 60 * 1_000;
const HELD_TEXT_FLUSH_MARGIN_MS = 200;

const HandoffFile = Schema.fromJsonString(
  Schema.Struct({
    expiresAt: Schema.Number,
    credentials: Schema.Array(
      Schema.Struct({
        tokenHash: Schema.String,
        requestNamespace: Schema.String,
        issuedAt: Schema.Number,
        thread: Schema.Struct({
          threadId: Schema.String,
          providerSessionId: Schema.String,
          providerInstanceId: Schema.String,
          subagent: Schema.optionalKey(Schema.Boolean),
        }),
        capabilities: Schema.Array(Schema.String),
      }),
    ),
  }),
);
const encodeHandoff = Schema.encodeSync(HandoffFile);
const decodeHandoff = Schema.decodeUnknownOption(HandoffFile);

/**
 * On a requested hot swap, hands the running ACP turns of `continuedThreads` to the keeper before
 * sessions stop. Held agents keep their T3 MCP tokens, so the next server must keep honoring them.
 */
export const handOffRunningAgents = Effect.fn("providerKeeper.handOffRunningAgents")(
  function* (continuedThreads: ReadonlySet<string>) {
    const keeper = yield* Effect.serviceOption(ProviderKeeper.ProviderKeeper);
    if (Option.isNone(keeper) || !(yield* keeper.value.takeHotSwapRequest)) return;
    const held = yield* keeper.value.holdRunningAgents(continuedThreads);
    const registry = yield* Effect.serviceOption(McpSessionRegistry.McpSessionRegistry);
    const config = yield* Effect.serviceOption(ServerConfig.ServerConfig);
    if (held === 0 || Option.isNone(registry) || Option.isNone(config)) return;
    const credentials = yield* registry.value.exportForHandoff;
    const text = encodeHandoff({
      expiresAt: (yield* Clock.currentTimeMillis) + CREDENTIALS_TTL_MS,
      credentials,
    });
    yield* Effect.sync(() => {
      const path = ProviderKeeper.mcpCredentialsPath(config.value.stateDir);
      NodeFS.writeFileSync(`${path}.pending`, text, { mode: 0o600 });
      NodeFS.renameSync(`${path}.pending`, path);
    });
    // Paragraph streaming holds text back until a boundary or until it idles. Held agents send this
    // server nothing more, so their last text idles out and is stored before sessions stop.
    yield* Effect.sleep(ASSISTANT_IDLE_FLUSH_MS + HELD_TEXT_FLUSH_MARGIN_MS);
  },
  Effect.catchCause((cause) => Effect.logWarning("Hot swap handoff failed", { cause })),
);

export const restoreHandedOffCredentials = Effect.gen(function* () {
  const registry = yield* Effect.serviceOption(McpSessionRegistry.McpSessionRegistry);
  const config = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  if (Option.isNone(registry) || Option.isNone(config)) return;
  const path = ProviderKeeper.mcpCredentialsPath(config.value.stateDir);
  const text = yield* Effect.sync(() => {
    try {
      const contents = NodeFS.readFileSync(path, "utf8");
      NodeFS.rmSync(path, { force: true });
      return contents;
    } catch {
      return undefined;
    }
  });
  if (text === undefined) return;
  const handoff = decodeHandoff(text);
  if (Option.isNone(handoff) || (yield* Clock.currentTimeMillis) >= handoff.value.expiresAt) return;
  yield* registry.value.importFromHandoff(
    handoff.value.credentials as ReadonlyArray<McpSessionRegistry.McpHandoffCredential>,
  );
  yield* Effect.logInfo("Restored T3 MCP credentials of held agents", {
    count: handoff.value.credentials.length,
  });
}).pipe(
  Effect.catchCause((cause) =>
    Effect.logWarning("Restoring held agent credentials failed", { cause }),
  ),
);

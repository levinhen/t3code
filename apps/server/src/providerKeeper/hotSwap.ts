// @effect-diagnostics nodeBuiltinImport:off - a one-shot private file between two server processes.
import * as NodeFS from "node:fs";

import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { isChromeBrowserProfileId } from "@t3tools/contracts/chromeHost";
import { PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as RestartLog from "../observability/RestartLog.ts";
import { ASSISTANT_IDLE_FLUSH_MS } from "../orchestration-v2/assistantStreaming.ts";
import * as PreviewManager from "../preview/Manager.ts";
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
    previewTabs: Schema.optionalKey(Schema.Array(PreviewSessionSnapshot)),
  }),
);
const encodeHandoff = Schema.encodeSync(HandoffFile);
const decodeHandoff = Schema.decodeUnknownOption(HandoffFile);

const settledPreviewSnapshot = (snapshot: PreviewSessionSnapshot): PreviewSessionSnapshot =>
  snapshot.navStatus._tag === "Loading"
    ? {
        ...snapshot,
        navStatus: { _tag: "Success", url: snapshot.navStatus.url, title: "" },
      }
    : snapshot;

/**
 * On a requested hot swap, hands the running ACP turns of `continuedThreads` to the keeper before
 * sessions stop. Held agents keep their T3 MCP tokens, so the next server must keep honoring them.
 */
export const handOffRunningAgents = Effect.fn("providerKeeper.handOffRunningAgents")(
  function* (continuedThreads: ReadonlySet<string>) {
    const keeper = yield* Effect.serviceOption(ProviderKeeper.ProviderKeeper);
    const hotSwap = Option.isSome(keeper) && (yield* keeper.value.takeHotSwapRequest);
    yield* RestartLog.record({
      event: "shutdown",
      hotSwap,
      continuedThreads: continuedThreads.size,
    });
    if (!hotSwap) return;
    const held = yield* keeper.value.holdRunningAgents(continuedThreads);
    const registry = yield* Effect.serviceOption(McpSessionRegistry.McpSessionRegistry);
    const config = yield* Effect.serviceOption(ServerConfig.ServerConfig);
    if (held === 0 || Option.isNone(registry) || Option.isNone(config)) return;
    const credentials = yield* registry.value.exportForHandoff;
    const previewManager = yield* Effect.serviceOption(PreviewManager.PreviewManager);
    // Chrome extension tabs outlive the server process in real Chrome; carry them over so the
    // extension does not close them on reconnect and held agents keep their tab assignments.
    const previewTabs = Option.isNone(previewManager)
      ? []
      : (yield* Effect.forEach(Array.from(continuedThreads), (threadId) =>
          previewManager.value.list({ threadId: ThreadId.make(threadId) }).pipe(
            Effect.map(({ sessions }) =>
              sessions
                .filter(
                  (session) =>
                    session.runtime === "server" &&
                    isChromeBrowserProfileId(session.profileId) &&
                    session.automationOwner !== undefined,
                )
                .map(settledPreviewSnapshot),
            ),
            Effect.orElseSucceed(() => [] as ReadonlyArray<PreviewSessionSnapshot>),
          ),
        )).flat();
    const text = encodeHandoff({
      expiresAt: (yield* Clock.currentTimeMillis) + CREDENTIALS_TTL_MS,
      credentials,
      ...(previewTabs.length === 0 ? {} : { previewTabs }),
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
  const previewManager = yield* Effect.serviceOption(PreviewManager.PreviewManager);
  const previewTabs = handoff.value.previewTabs ?? [];
  if (Option.isSome(previewManager) && previewTabs.length > 0) {
    for (const snapshot of previewTabs) {
      yield* previewManager.value.restore(snapshot);
      yield* RestartLog.record({
        event: "preview",
        threadId: snapshot.threadId,
        tabId: snapshot.tabId,
        outcome: "restored",
        reason: "chrome-handoff",
      });
    }
  }
  yield* Effect.logInfo("Restored T3 MCP credentials of held agents", {
    count: handoff.value.credentials.length,
    ...(previewTabs.length === 0 ? {} : { previewTabs: previewTabs.length }),
  });
}).pipe(
  Effect.catchCause((cause) =>
    Effect.logWarning("Restoring held agent credentials failed", { cause }),
  ),
);

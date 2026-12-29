import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { RotatingFileSink } from "@t3tools/shared/logging";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import packageJson from "../../package.json" with { type: "json" };
import * as ServerConfig from "../config.ts";

export const RESTART_LOG_FILE = "server-restarts.ndjson";
/**
 * Five files of 1 MiB. A deploy with six running threads writes about 4 KB, so this keeps well over
 * two weeks of a busy fork, where the trace file keeps hours.
 */
const MAX_BYTES = 1024 * 1024;
const MAX_BACKUPS = 4;

/** IDs, outcomes and fixed reasons only: never message text, prompts, tool arguments or secrets. */
export type RestartLogEntry =
  | { readonly event: "start"; readonly version: string }
  /** Shutdown began. Without a `stop` after it, the server was killed before it finished. */
  | { readonly event: "shutdown"; readonly hotSwap: boolean; readonly continuedThreads: number }
  /** What the old server did with the agent of a thread the next one continues. */
  | {
      readonly event: "handover";
      readonly threadId: string;
      readonly outcome: "held" | "cold";
      readonly reason?: string;
    }
  /** The next server stopped a held agent it could not serve. */
  | {
      readonly event: "takeover-refused";
      readonly protocol: string;
      readonly threadId?: string;
      readonly reason: string;
    }
  /** Whether the continued run joined the turn its agent kept running. */
  | {
      readonly event: "resumed";
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly outcome: "joined" | "cold";
    }
  | {
      readonly event: "continuation";
      readonly threadId: ThreadId;
      readonly sourceRunId: RunId;
      readonly outcome: "continued" | "skipped";
      readonly runId?: RunId | undefined;
      readonly reason?: string;
      /** Set when the agent process was lost while this server kept running. */
      readonly cause?: string;
    }
  | {
      readonly event: "preview";
      readonly threadId: string;
      readonly tabId: string;
      readonly runId?: RunId | undefined;
      readonly outcome: "restored" | "reattached" | "unavailable" | "closed" | "detached" | "kept";
      readonly reason: string;
    }
  | { readonly event: "stop" };

/** The few events that explain what a restart did to a thread, kept for weeks in a local file. */
export class RestartLog extends Context.Reference<{
  readonly record: (entry: RestartLogEntry) => Effect.Effect<void>;
}>("t3/observability/RestartLog", {
  defaultValue: () => ({ record: () => Effect.void }),
}) {}

export const record = Effect.fnUntraced(function* (entry: RestartLogEntry) {
  yield* (yield* RestartLog).record(entry);
});

const encodeLine = Schema.encodeUnknownSync(Schema.fromJsonString(Schema.Unknown));

/** Records the start when built and the stop when released, so it belongs below every service. */
export const layer = Layer.effect(
  RestartLog,
  Effect.gen(function* () {
    const { serverTracePath } = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    const filePath = path.join(path.dirname(serverTracePath), RESTART_LOG_FILE);
    // Opened per entry: hours pass between restarts, and a failure must not outlive its cause.
    const append = (line: string) =>
      Effect.sync(() =>
        new RotatingFileSink({
          filePath,
          maxBytes: MAX_BYTES,
          maxFiles: MAX_BACKUPS,
          throwOnError: true,
        }).write(line),
      );
    const record = Effect.fnUntraced(
      function* (entry: RestartLogEntry) {
        const time = DateTime.formatIso(yield* DateTime.now);
        yield* append(`${encodeLine({ time, pid: process.pid, ...entry })}\n`);
      },
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not write the restart log", { filePath, cause }),
      ),
    );
    yield* record({ event: "start", version: packageJson.version });
    yield* Effect.addFinalizer(() => record({ event: "stop" }));
    return RestartLog.of({ record });
  }),
);

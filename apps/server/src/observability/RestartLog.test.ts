import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import packageJson from "../../package.json" with { type: "json" };
import * as ServerConfig from "../config.ts";
import * as RestartLog from "./RestartLog.ts";

const decodeLine = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const layerConfig = ServerConfig.layerTest(process.cwd(), { prefix: "restart-log-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
);

const logPath = Effect.gen(function* () {
  const { serverTracePath } = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  return path.join(path.dirname(serverTracePath), RestartLog.RESTART_LOG_FILE);
});

it.effect("appends each server's start, its restart events and its stop to one file", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const threadId = ThreadId.make("thread:log");
    const runId = RunId.make("run:log");
    const server = (entry: RestartLog.RestartLogEntry) =>
      RestartLog.record(entry).pipe(Effect.provide(RestartLog.layer));

    yield* server({ event: "handover", threadId, outcome: "cold", reason: "idle" });
    yield* TestClock.adjust("1 minute");
    yield* server({ event: "resumed", threadId, runId, outcome: "joined" });

    const lines = (yield* fs.readFileString(yield* logPath)).trimEnd().split("\n");
    const { pid } = process;
    const first = { time: "1970-01-01T00:00:00.000Z", pid };
    const second = { time: "1970-01-01T00:01:00.000Z", pid };
    const { version } = packageJson;
    assert.deepStrictEqual(
      lines.map((line) => decodeLine(line)),
      [
        { ...first, event: "start", version },
        { ...first, event: "handover", threadId, outcome: "cold", reason: "idle" },
        { ...first, event: "stop" },
        { ...second, event: "start", version },
        { ...second, event: "resumed", threadId, runId, outcome: "joined" },
        { ...second, event: "stop" },
      ],
    );
  }).pipe(Effect.provide(layerConfig)),
);

it.effect("a log that cannot be written never fails the server", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    // A directory in the file's place refuses every append.
    yield* fs.makeDirectory(yield* logPath, { recursive: true });
    yield* RestartLog.record({ event: "shutdown", hotSwap: true, continuedThreads: 1 }).pipe(
      Effect.provide(RestartLog.layer),
    );
  }).pipe(Effect.provide(layerConfig)),
);

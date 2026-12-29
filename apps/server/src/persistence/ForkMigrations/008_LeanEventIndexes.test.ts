import { assert, it } from "@effect/vitest";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const SERVER_ROOT = NodeURL.fileURLToPath(new URL("../../../", import.meta.url));

// 008 drops these from live databases, where a statement that names one fails with "no such index".
const DROPPED = [
  "idx_orchestration_events_application_high_water",
  "idx_orchestration_events_application_sequence",
  "idx_orch_events_stream_sequence",
  "fork_orchestration_events_task_group_sequence",
] as const;

// Migrations that create one of them, or that every database runs before 008.
const ALLOWED: Partial<Record<string, ReadonlyArray<(typeof DROPPED)[number]>>> = {
  "src/persistence/Migrations/001_OrchestrationEvents.ts": ["idx_orch_events_stream_sequence"],
  "src/persistence/Migrations/066_RepairClientSettlementTimestamps.ts": [
    "idx_orch_events_stream_sequence",
  ],
  "src/persistence/Migrations/OrchestrationV2/ApplicationEventSource.ts": [
    "idx_orchestration_events_application_sequence",
  ],
  "src/persistence/Migrations/OrchestrationV2/ApplicationEventSequenceIndexes.ts": [
    "idx_orchestration_events_application_high_water",
  ],
  "src/persistence/ForkMigrations/002_OwnIndexes.ts": [
    "idx_orchestration_events_application_high_water",
  ],
  "src/persistence/ForkMigrations/007_TaskGroupEventIndex.ts": [
    "fork_orchestration_events_task_group_sequence",
  ],
  "src/persistence/Migrations/185_FewerEventIndexWrites.ts": ["idx_orch_events_stream_sequence"],
  "src/persistence/ForkMigrations/008_LeanEventIndexes.ts": DROPPED,
};

it("names the event indexes fork migration 008 drops only in migrations that run before it", () => {
  const mentions = ["src", "scripts"].flatMap((dir) =>
    NodeFS.readdirSync(NodePath.join(SERVER_ROOT, dir), { recursive: true, encoding: "utf8" })
      .map((file) => NodePath.join(dir, file).split(NodePath.sep).join("/"))
      .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
      .flatMap((file) => {
        const source = NodeFS.readFileSync(NodePath.join(SERVER_ROOT, file), "utf8");
        return DROPPED.filter(
          (name) => source.includes(name) && !ALLOWED[file]?.includes(name),
        ).map((name) => `${file}: ${name}`);
      }),
  );
  assert.deepStrictEqual(mentions, []);
});

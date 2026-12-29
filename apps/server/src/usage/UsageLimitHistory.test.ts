import { expect, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../persistence/Migrations.ts";
import { recordLimits } from "./UsageLimitHistory.ts";

const claude = (
  minute: number,
  windows: ReadonlyArray<Pick<ServerProviderUsageWindow, "id" | "usedPercent" | "resetsAt">>,
  email = "one@example.com",
): ServerProvider => {
  const checkedAt = `2026-12-23T10:${String(minute).padStart(2, "0")}:00.000Z`;
  return {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    driver: ProviderDriverKind.make("claudeAgent"),
    enabled: true,
    installed: true,
    version: "2.1.305",
    status: "ready",
    auth: { status: "authenticated", email },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt,
      windows: windows.map((window) => ({ kind: "session", label: "Session", ...window })),
    },
  };
};

const savedSamples = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    readonly checked_at: string;
    readonly account: string;
    readonly window_id: string;
    readonly used_percent: number;
  }>`SELECT * FROM fork_usage_limit_samples ORDER BY id`;
  return rows.map(
    (row) =>
      `${row.checked_at.slice(11, 16)} ${row.account.split("@")[0]} ${row.window_id} ${row.used_percent}`,
  );
});

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("UsageLimitHistory", (it) => {
  it.effect("saves a window when it fills, resets or belongs to another account", () =>
    Effect.gen(function* () {
      yield* runMigrations();
      const first = "2026-12-23T12:00:00.000Z";
      const second = "2026-12-23T17:00:00.000Z";
      const weekly = { id: "weekly", usedPercent: 40 };
      yield* recordLimits(
        Stream.fromIterable([
          [claude(0, [{ id: "five_hour", usedPercent: 10, resetsAt: first }, weekly])],
          // Same reading, with the reset time drifting by a second.
          [
            claude(1, [
              { id: "five_hour", usedPercent: 10, resetsAt: "2026-12-23T12:00:01.000Z" },
              weekly,
            ]),
          ],
          [claude(2, [{ id: "five_hour", usedPercent: 12, resetsAt: first }, weekly])],
          // The next session is already as full as the last one was.
          [claude(3, [{ id: "five_hour", usedPercent: 12, resetsAt: second }, weekly])],
          [claude(4, [{ id: "five_hour", usedPercent: 0 }], "two@example.com")],
          [claude(5, [{ id: "five_hour", usedPercent: 0, resetsAt: second }], "two@example.com")],
        ]),
      );
      const saved = [
        "10:00 one five_hour 10",
        "10:00 one weekly 40",
        "10:02 one five_hour 12",
        "10:03 one five_hour 12",
        "10:04 two five_hour 0",
      ];
      expect(yield* savedSamples).toEqual(saved);

      // A restarted server reads the same limits again.
      yield* recordLimits(
        Stream.make([claude(6, [{ id: "five_hour", usedPercent: 12, resetsAt: second }, weekly])]),
      );
      expect(yield* savedSamples).toEqual(saved);
    }),
  );
});

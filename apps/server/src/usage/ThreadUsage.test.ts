import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../persistence/Migrations.ts";
import type { SessionUsage } from "./sessionUsage.ts";
import * as ThreadUsage from "./ThreadUsage.ts";

const layer = ThreadUsage.layer.pipe(
  Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
  Layer.provideMerge(NodeServices.layer),
);

const AT = "2026-12-22T12:00:00.000Z";

const seedThread = Effect.fn("seedThread")(function* (
  id: string,
  options: {
    readonly session?: string;
    readonly parent?: string;
    readonly sidebarParent?: unknown;
    readonly deleted?: boolean;
  } = {},
) {
  const sql = yield* SqlClient.SqlClient;
  const payload = JSON.stringify({
    lineage: {
      parentThreadId: options.parent ?? null,
      relationshipToParent: options.parent === undefined ? null : "subagent",
      rootThreadId: options.parent ?? id,
    },
    ...(options.sidebarParent === undefined ? {} : { sidebarParent: options.sidebarParent }),
  });
  yield* sql`
    INSERT INTO orchestration_v2_projection_threads (
      thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
      created_at, updated_at, deleted_at, payload_json
    ) VALUES (
      ${id}, 'project', ${`Title of ${id}`}, 'claudeAgent', 'full-access', 'default',
      ${AT}, ${AT}, ${options.deleted === true ? AT : null}, ${payload}
    )
  `;
  if (options.session === undefined) return;
  yield* sql`
    INSERT INTO orchestration_v2_projection_provider_threads (
      provider_thread_id, thread_id, provider, status, updated_at, payload_json
    ) VALUES (
      ${`provider-${id}`}, ${id}, 'claudeAgent', 'idle', ${AT},
      ${JSON.stringify({ nativeThreadRef: { nativeId: options.session } })}
    )
  `;
});

const session = (
  sessionId: string,
  totalTokens: number,
  provider: SessionUsage["provider"] = "claude",
): SessionUsage => ({
  provider,
  sessionId,
  totalTokens,
  costUsd: totalTokens / 1_000,
  unpricedTokens: 0,
});

it.effect("assigns sessions to threads and names the parents their children add up under", () =>
  Effect.gen(function* () {
    yield* runMigrations();
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO projection_projects (
        project_id, title, workspace_root, scripts_json, created_at, updated_at, deleted_at
      ) VALUES ('project', 'T3 Code', '/repo', '[]', ${AT}, ${AT}, ${AT})
    `;
    yield* seedThread("quiet-parent");
    yield* seedThread("child", { session: "s-child", parent: "quiet-parent" });
    yield* seedThread("grandchild", { session: "s-grandchild", parent: "child", deleted: true });
    yield* seedThread("moved-out", {
      session: "s-moved",
      parent: "quiet-parent",
      sidebarParent: { kind: "top_level" },
    });
    yield* seedThread("unused", { session: "s-unused" });

    const { read } = yield* ThreadUsage.ThreadUsage;
    const result = yield* read({
      sessions: [
        session("s-child", 100),
        session("s-child", 20, "codex"),
        session("s-grandchild", 7),
        session("s-moved", 3),
        session("s-outside-t3", 5_000),
      ],
      antigravityDirs: [],
    });

    const threads = Object.fromEntries(
      (result?.threads ?? []).map((thread) => [
        thread.threadId,
        [
          thread.parentThreadId ?? null,
          thread.deleted ?? false,
          ...thread.usage.map((share) => `${share.provider}:${share.totalTokens}`),
        ],
      ]),
    );
    expect(threads).toEqual({
      "quiet-parent": [null, false],
      child: ["quiet-parent", false, "claude:100", "codex:20"],
      grandchild: ["child", true, "claude:7"],
      "moved-out": [null, false, "claude:3"],
    });
    expect(result?.projects).toEqual([{ projectId: "project", title: "T3 Code" }]);
  }).pipe(Effect.provide(layer)),
);

it.effect("credits conversations agy spawned on its own to the thread that ran the parent", () =>
  Effect.gen(function* () {
    yield* runMigrations();
    yield* seedThread("neon", { session: "root" });
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const profile = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-thread-usage-" });
    for (const [parent, child] of [
      ["root", "spawned"],
      ["spawned", "nested"],
    ] as const) {
      const dir = path.join(profile, "brain", parent, ".system_generated", "subagents");
      yield* fileSystem.makeDirectory(dir, { recursive: true });
      yield* fileSystem.writeFileString(path.join(dir, `${child}.json`), "{}");
    }

    const { read } = yield* ThreadUsage.ThreadUsage;
    const result = yield* read({
      sessions: ["root", "spawned", "nested", "unrelated"].map((id) =>
        session(id, 10, "antigravity"),
      ),
      antigravityDirs: [path.join(profile, "conversations")],
    });

    expect(result?.threads.map(({ threadId, usage }) => [threadId, usage])).toEqual([
      ["neon", [{ provider: "antigravity", totalTokens: 30, costUsd: 0.03 }]],
    ]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

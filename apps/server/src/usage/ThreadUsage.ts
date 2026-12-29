import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { isListedThreadLineage, OrchestrationV2AppThreadLineage, OrchestrationV2DelegatedFrom, ThreadSidebarParent } from "@t3tools/contracts/orchestrationV2";
import type { UsageByThread, UsageThread, UsageThreadShare } from "@t3tools/contracts/usage";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { readAntigravityParentSessions } from "../provider/Drivers/antigravityParentSessions.ts";
import type { SessionUsage } from "./sessionUsage.ts";

export class ThreadUsage extends Context.Service<
  ThreadUsage,
  {
    /** Assigns sessions to the threads that ran them; undefined when the threads cannot be read. */
    readonly read: (input: {
      readonly sessions: readonly SessionUsage[];
      readonly antigravityDirs: readonly string[];
    }) => Effect.Effect<UsageByThread | undefined>;
  }
>()("t3/usage/ThreadUsage") {}

const encodeIds = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));
const decodeLineage = Schema.decodeUnknownOption(
  Schema.fromJsonString(OrchestrationV2AppThreadLineage),
);
const decodeSidebarParent = Schema.decodeUnknownOption(Schema.fromJsonString(ThreadSidebarParent));
const decodeDelegatedFrom = Schema.decodeUnknownOption(
  Schema.fromJsonString(OrchestrationV2DelegatedFrom),
);

interface ThreadRow {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly deleted: number;
  readonly lineage: string | null;
  readonly sidebarParent: string | null;
  readonly delegatedFrom: string | null;
}

/** Follows the client's `sidebarParentThreadRef`, so children add up under the row that shows them. */
function parentOf(row: ThreadRow): Pick<UsageThread, "parentThreadId" | "parentEnvironmentId"> {
  const placed = Option.getOrUndefined(decodeSidebarParent(row.sidebarParent));
  if (placed?.kind === "top_level") return {};
  if (placed?.kind === "thread") return { parentThreadId: placed.threadId };
  const lineage = Option.getOrUndefined(decodeLineage(row.lineage));
  if (lineage !== undefined && !isListedThreadLineage(lineage)) {
    return lineage.parentThreadId === null ? {} : { parentThreadId: lineage.parentThreadId };
  }
  const delegated = Option.getOrUndefined(decodeDelegatedFrom(row.delegatedFrom));
  return delegated === undefined
    ? {}
    : { parentThreadId: delegated.threadId, parentEnvironmentId: delegated.environmentId };
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const fileContext = yield* Effect.context<FileSystem.FileSystem | Path.Path>();

  // The expression must match Migration 164's index, which covers this whole read.
  const threadBySession = sql<{ readonly sessionId: string; readonly threadId: string }>`
    SELECT CASE
        WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.nativeThreadRef.nativeId')
      END AS "sessionId",
      thread_id AS "threadId"
    FROM orchestration_v2_projection_provider_threads
    WHERE (
      CASE
        WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.nativeThreadRef.nativeId')
      END
    ) IS NOT NULL
      AND thread_id IS NOT NULL
  `.pipe(
    NodeSqliteClient.readOnly,
    Effect.map((rows) => new Map(rows.map((row) => [row.sessionId, row.threadId]))),
  );

  const threadRows = (ids: Iterable<string>) =>
    sql<ThreadRow>`
      SELECT thread_id AS id, project_id AS "projectId", title,
        deleted_at IS NOT NULL AS deleted,
        json_extract(payload_json, '$.lineage') AS lineage,
        json_extract(payload_json, '$.sidebarParent') AS "sidebarParent",
        json_extract(payload_json, '$.delegatedFrom') AS "delegatedFrom"
      FROM orchestration_v2_projection_threads
      WHERE thread_id IN (SELECT value FROM json_each(${encodeIds([...ids])}))
    `.pipe(NodeSqliteClient.readOnly);

  const projectTitles = (ids: Iterable<string>) =>
    sql<{ readonly projectId: string; readonly title: string }>`
      SELECT project_id AS "projectId", title
      FROM projection_projects
      WHERE project_id IN (SELECT value FROM json_each(${encodeIds([...ids])}))
    `.pipe(NodeSqliteClient.readOnly);

  const read = Effect.fn("ThreadUsage.read")(
    function* ({
      sessions,
      antigravityDirs,
    }: {
      readonly sessions: readonly SessionUsage[];
      readonly antigravityDirs: readonly string[];
    }) {
      const threads = yield* threadBySession;
      const hasForeignChild = sessions.some(
        ({ provider, sessionId }) => provider === "antigravity" && !threads.has(sessionId),
      );
      const parentSessions = hasForeignChild
        ? yield* readAntigravityParentSessions(antigravityDirs).pipe(
            Effect.provideContext(fileContext),
          )
        : new Map<string, string>();
      const threadOf = (sessionId: string) => {
        const visited = new Set<string>();
        let current: string | undefined = sessionId;
        while (current !== undefined && !visited.has(current)) {
          const threadId = threads.get(current);
          if (threadId !== undefined) return threadId;
          visited.add(current);
          current = parentSessions.get(current);
        }
        return undefined;
      };

      const usage = new Map<string, Map<UsageThreadShare["provider"], UsageThreadShare>>();
      for (const session of sessions) {
        const threadId = threadOf(session.sessionId);
        if (threadId === undefined) continue;
        let shares = usage.get(threadId);
        if (shares === undefined) usage.set(threadId, (shares = new Map()));
        const held = shares.get(session.provider);
        const unpricedTokens = (held?.unpricedTokens ?? 0) + session.unpricedTokens;
        shares.set(session.provider, {
          provider: session.provider,
          totalTokens: (held?.totalTokens ?? 0) + session.totalTokens,
          costUsd: (held?.costUsd ?? 0) + session.costUsd,
          ...(unpricedTokens === 0 ? {} : { unpricedTokens }),
        });
      }

      const result = new Map<string, UsageThread>();
      let wanted = new Set(usage.keys());
      while (wanted.size > 0) {
        const rows = yield* threadRows(wanted);
        const parents = new Set<string>();
        for (const row of rows) {
          const parent = parentOf(row);
          result.set(row.id, {
            threadId: ThreadId.make(row.id),
            projectId: ProjectId.make(row.projectId),
            title: row.title,
            ...parent,
            ...(row.deleted === 1 ? { deleted: true as const } : {}),
            usage: [...(usage.get(row.id)?.values() ?? [])].map((share) => ({
              ...share,
              costUsd: Math.round(share.costUsd * 1e4) / 1e4,
            })),
          });
          if (parent.parentThreadId !== undefined) parents.add(parent.parentThreadId);
        }
        wanted = new Set([...parents].filter((id) => !result.has(id)));
      }

      const projects = yield* projectTitles(
        new Set([...result.values()].map(({ projectId }) => projectId)),
      );
      return {
        threads: [...result.values()],
        projects: projects.map(({ projectId, title }) => ({
          projectId: ProjectId.make(projectId),
          title,
        })),
      } satisfies UsageByThread;
    },
    // The rest of the page works without the split.
    Effect.catchCause((cause) =>
      Effect.logWarning("failed to assign usage to threads", { cause }).pipe(Effect.as(undefined)),
    ),
  );

  return ThreadUsage.of({ read });
});

export const layer = Layer.effect(ThreadUsage, make);

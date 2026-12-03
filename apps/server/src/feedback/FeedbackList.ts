// `t3 feedback list` reads the local table directly through a read-only connection, so the list
// needs no agent tool and never writes. SQLite allows this read beside a running server.
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as Settings from "../serverSettings.ts";
import {
  FeedbackOffError,
  FeedbackStorageError,
  FeedbackTrace,
  type ListedFeedbackReport,
} from "./FeedbackReport.ts";

const LIST_LIMIT = 50;
const decodeTrace = Schema.decodeUnknownEffect(Schema.NullOr(Schema.fromJsonString(FeedbackTrace)));

/**
 * The most recent reports in this database, newest first, exactly as stored. A database from
 * before agent feedback has no table yet, and so no reports.
 */
export const readFeedbackReports = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [table] = yield* sql<{ readonly count: number }>`
    SELECT COUNT(*) AS count FROM sqlite_schema WHERE type = 'table' AND name = 'agent_feedback'`.pipe(
    Effect.mapError((cause) => new FeedbackStorageError({ cause })),
  );
  if ((table?.count ?? 0) === 0) return [];
  const rows = yield* sql<
    Omit<ListedFeedbackReport, "userRequested" | "trace"> & {
      readonly userRequested: number;
      readonly trace: string | null;
    }
  >`
    SELECT f.id, f.thread_id AS "threadId", f.created_at AS "createdAt", f.kind, f.subject,
      f.expected, f.actual, f.workaround, f.user_requested AS "userRequested", f.trace, f.source,
      a.thread_id AS "analysisThreadId", a.started_at AS "analysisStartedAt"
    FROM agent_feedback f LEFT JOIN fork_agent_feedback_analysis a ON a.report_id = f.id
    ORDER BY f.rowid DESC LIMIT ${LIST_LIMIT}`.pipe(
    Effect.mapError((cause) => new FeedbackStorageError({ cause })),
  );
  return yield* Effect.forEach(rows, (row) =>
    decodeTrace(row.trace).pipe(
      Effect.mapError((cause) => new FeedbackStorageError({ cause })),
      Effect.map((trace): ListedFeedbackReport => ({
        ...row,
        trace,
        userRequested: row.userRequested === 1,
      })),
    ),
  );
}).pipe(Effect.withSpan("FeedbackList.readFeedbackReports"));

/** The reports, or the settings line while agent feedback is off. */
export const listFeedbackReports = Effect.gen(function* () {
  const settings = yield* Settings.ServerSettingsService;
  const { agentFeedback } = yield* settings.getSettings.pipe(
    Effect.mapError((cause) => new FeedbackStorageError({ cause })),
  );
  if (agentFeedback.mode === "off") return yield* new FeedbackOffError({});
  return yield* readFeedbackReports;
});

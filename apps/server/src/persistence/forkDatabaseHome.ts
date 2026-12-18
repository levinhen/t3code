import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

export class CopiedDatabaseError extends Schema.TaggedError<CopiedDatabaseError>()(
  "CopiedDatabaseError",
  { databasePath: Schema.String, homePath: Schema.String, baseDir: Schema.String },
) {
  override get message(): string {
    return `${this.databasePath} is a copy: a server last ran on it at ${this.homePath}. Started here, it would resume that server's running turns on the same provider sessions and stop them there, so this server did not start. For a dev database, run \`vp run migrate-dev-db --base-dir ${this.baseDir}\`, which replaces the copy with a seeded one, then start again. Only if you moved this T3 home yourself and no server uses the old one, run \`sqlite3 '${this.databasePath}' 'DELETE FROM fork_database_home'\` and start again.`;
  }
}

/**
 * A database remembers the path a server first served it from. Served from another path it is a
 * raw copy, which still holds the original's running turns, schedules and watches, so the server
 * refuses it. Seeds (`migrate-dev-db`) carry no path and are claimed by their first server.
 */
const claimDatabaseHome = Effect.fn("ForkDatabaseHome.claim")(function* (dbPath: string) {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const here = yield* fs.realPath(dbPath);
  const comparable = (file: string) => (platform === "linux" ? file : file.toLowerCase());
  const [home] = yield* sql<{ readonly path: string }>`SELECT path FROM fork_database_home`;
  if (home === undefined) {
    yield* sql`INSERT INTO fork_database_home (id, path) VALUES (1, ${here})`;
    return;
  }
  if (comparable(home.path) === comparable(here)) return;
  return yield* new CopiedDatabaseError({
    databasePath: here,
    homePath: home.path,
    baseDir: path.dirname(path.dirname(here)),
  });
});

/** Runs the claim once the database layer has opened and migrated `dbPath`. */
export const claimingDatabaseHome =
  <E, R>(fromPath: (dbPath: string) => Layer.Layer<SqlClient.SqlClient, E, R>) =>
  (dbPath: string) =>
    Layer.provideMerge(Layer.effectDiscard(claimDatabaseHome(dbPath)), fromPath(dbPath));

/** For tools that make a copy safe to serve: its next server claims it. */
export const forgetDatabaseHome = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'fork_database_home'`;
  if (tables.length > 0) yield* sql`DELETE FROM fork_database_home`;
});

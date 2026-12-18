import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import {
  CopiedDatabaseError,
  claimingDatabaseHome,
  forgetDatabaseHome,
} from "./forkDatabaseHome.ts";
import * as SqlitePersistence from "./Sqlite.ts";

const serve = (dbPath: string) =>
  Effect.scoped(Layer.build(claimingDatabaseHome(SqlitePersistence.layerFromPath)(dbPath)));

it.layer(NodeServices.layer)("fork database home", (it) => {
  it.effect("refuses a raw copy of a served database until a tool forgets its home", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "t3-fork-database-home-" }),
      );
      const live = path.join(dir, "live", "userdata", "statev2.sqlite");
      const copy = path.join(dir, "dev", "userdata", "statev2.sqlite");

      yield* serve(live);
      yield* serve(live);
      yield* fs.makeDirectory(path.dirname(copy), { recursive: true });
      yield* fs.copyFile(live, copy);

      const refused = yield* Effect.flip(serve(copy));
      assert.instanceOf(refused, CopiedDatabaseError);
      assert.deepStrictEqual(
        {
          databasePath: refused.databasePath,
          homePath: refused.homePath,
          baseDir: refused.baseDir,
        },
        { databasePath: copy, homePath: live, baseDir: path.join(dir, "dev") },
      );
      assert.include(refused.message, `vp run migrate-dev-db --base-dir ${path.join(dir, "dev")}`);

      yield* forgetDatabaseHome.pipe(Effect.provide(SqlitePersistence.layerFromPath(copy)));
      yield* serve(copy);
      yield* serve(copy);
      yield* serve(live);
    }),
  );

  it.effect("forgets nothing in a database no fork server has migrated", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-fork-database-home-old-" });
      const tables = yield* Effect.gen(function* () {
        yield* forgetDatabaseHome;
        const sql = yield* SqlClient.SqlClient;
        return yield* sql`SELECT name FROM sqlite_master WHERE type = 'table'`;
      }).pipe(
        Effect.provide(NodeSqliteClient.layer({ filename: path.join(dir, "statev2.sqlite") })),
      );
      assert.deepStrictEqual(tables, []);
    }),
  );
});

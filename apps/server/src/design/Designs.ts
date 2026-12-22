// Designs started with `/design`: which thread makes one, its folder, and what the user did on the
// design page. The pages themselves are files in the thread's workspace, which clients read.
import {
  Design,
  DesignError,
  DesignStep,
  ThreadId,
  type DesignAddStepInput,
  type DesignCreateInput,
  type DesignsSnapshot,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

/** Every client gets the whole list, so it ends somewhere; an older design keeps its thread. */
const MAX_LISTED = 200;

interface DesignRow {
  readonly thread_id: string;
  readonly folder: string;
  readonly origin_thread_id: string | null;
  readonly steps: string;
  readonly created_at: string;
}

const StepsJson = Schema.fromJsonString(Schema.Array(DesignStep));
const encodeSteps = Schema.encodeEffect(StepsJson);
const decodeSteps = Schema.decodeEffect(StepsJson);

const designOf = Effect.fn("Designs.designOf")(function* (row: DesignRow) {
  return {
    threadId: ThreadId.make(row.thread_id),
    folder: row.folder,
    originThreadId: row.origin_thread_id === null ? null : ThreadId.make(row.origin_thread_id),
    steps: yield* decodeSteps(row.steps),
    createdAt: row.created_at,
  } satisfies Design;
});

const unavailable = (cause: unknown) => new DesignError({ reason: "unavailable", cause });

export class Designs extends Context.Service<
  Designs,
  {
    /** The designs now, then again after every change. */
    readonly subscribe: () => Stream.Stream<DesignsSnapshot, DesignError>;
    readonly create: (input: DesignCreateInput) => Effect.Effect<Design, DesignError>;
    readonly addStep: (input: DesignAddStepInput) => Effect.Effect<Design, DesignError>;
  }
>()("t3/design/Designs") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const changes = yield* PubSub.sliding<void>(1);

  const list = Effect.fn("Designs.list")(function* () {
    const rows = yield* sql<DesignRow>`
      SELECT thread_id, folder, origin_thread_id, steps, created_at FROM fork_designs
      ORDER BY created_at DESC, rowid DESC LIMIT ${MAX_LISTED}
    `;
    return { designs: yield* Effect.forEach(rows, designOf) };
  }, Effect.mapError(unavailable));

  const subscribe = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before reading so a change during the read still reaches the stream.
        const subscription = yield* PubSub.subscribe(changes);
        return Stream.concat(
          Stream.fromEffect(list()),
          Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => list())),
        );
      }),
    );

  const create = Effect.fn("Designs.create")(
    function* (input: DesignCreateInput) {
      const rows = yield* sql<{ readonly folder: string }>`SELECT folder FROM fork_designs`;
      // Compared without case: on macOS and Windows both names are one folder.
      const taken = new Set(rows.map(({ folder }) => folder.toLowerCase()));
      const base = `design/${input.name}`;
      let folder = base;
      for (let count = 2; taken.has(folder.toLowerCase()); count += 1) folder = `${base}-${count}`;
      const design: Design = {
        threadId: input.threadId,
        folder,
        originThreadId: input.originThreadId,
        steps: [],
        createdAt: DateTime.formatIso(yield* DateTime.now),
      };
      yield* sql`INSERT INTO fork_designs ${sql.insert({
        thread_id: design.threadId,
        folder: design.folder,
        origin_thread_id: design.originThreadId,
        steps: yield* encodeSteps(design.steps),
        created_at: design.createdAt,
      })}`;
      return design;
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.mapError(unavailable)),
    Effect.tap(() => PubSub.publish(changes, undefined)),
  );

  const addStep = Effect.fn("Designs.addStep")(
    function* ({ threadId, step }: DesignAddStepInput) {
      const [row] = yield* sql<DesignRow>`
        SELECT thread_id, folder, origin_thread_id, steps, created_at FROM fork_designs
        WHERE thread_id = ${threadId}
      `;
      if (row === undefined) return yield* new DesignError({ reason: "missing" });
      const design = yield* designOf(row);
      const steps = [...design.steps, step];
      yield* sql`
        UPDATE fork_designs SET steps = ${yield* encodeSteps(steps)} WHERE thread_id = ${threadId}
      `;
      return { ...design, steps };
    },
    (effect) =>
      sql
        .withTransaction(effect)
        .pipe(
          Effect.mapError((error) => (error._tag === "DesignError" ? error : unavailable(error))),
        ),
    Effect.tap(() => PubSub.publish(changes, undefined)),
  );

  return Designs.of({ subscribe, create, addStep });
});

export const layer = Layer.effect(Designs, make);

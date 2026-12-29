// Designs: which thread makes one, its folder, and what the user did on the design page. `/design`
// starts one in the current thread; a board holds several screens, each a design made by a sub of
// the thread that organizes them. The pages are files in the thread's workspace, which clients read.
import { type RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { Design, type DesignBoard, DesignError, DesignScreen, DesignStep, type DesignVariantRef, type DesignAddStepInput, type DesignCreateInput, type DesignSetAsideInput, type DesignsSnapshot } from "@t3tools/contracts/designs";
import {
  DESIGN_OLD_FOLDER,
  designFolderName,
  designLead,
  designProgress,
  designScreenTask,
  designUnaskedRound,
  designVariantFile,
  designVariantName,
  designVariantsInUse,
  readDesignMessage,
  readDesignVariantFile,
} from "@t3tools/shared/designStudio";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";

// Google DESIGN.md permits a single section. No palette, type or layout to imitate.
const REVIEW_HEADER = `---
version: alpha
name: Design feedback
---

## Do's and Don'ts

`;

/** Every client gets the whole list, so it ends somewhere; an older design keeps its thread. */
const MAX_LISTED = 200;

interface DesignRow {
  readonly thread_id: string;
  readonly folder: string;
  readonly title: string | null;
  readonly origin_thread_id: string | null;
  readonly steps: string;
  readonly created_at: string;
}

interface BoardRow {
  readonly thread_id: string;
  readonly title: string;
  readonly folder: string;
  readonly screens: string;
  readonly lead: string | null;
  readonly created_at: string;
}

const StepsJson = Schema.fromJsonString(Schema.Array(DesignStep));
const encodeSteps = Schema.encodeEffect(StepsJson);
const decodeSteps = Schema.decodeEffect(StepsJson);

const designOf = Effect.fn("Designs.designOf")(function* (row: DesignRow) {
  return {
    threadId: ThreadId.make(row.thread_id),
    folder: row.folder,
    ...(row.title === null ? {} : { title: row.title }),
    originThreadId: row.origin_thread_id === null ? null : ThreadId.make(row.origin_thread_id),
    steps: yield* decodeSteps(row.steps),
    createdAt: row.created_at,
  } satisfies Design;
});

const ScreensJson = Schema.fromJsonString(Schema.Array(DesignScreen));
const encodeScreens = Schema.encodeEffect(ScreensJson);
const decodeScreens = Schema.decodeEffect(ScreensJson);

const boardOf = Effect.fn("Designs.boardOf")(function* (row: BoardRow) {
  return {
    threadId: ThreadId.make(row.thread_id),
    title: row.title,
    folder: row.folder,
    screens: yield* decodeScreens(row.screens),
    lead: row.lead,
    createdAt: row.created_at,
  } satisfies DesignBoard;
});

const unavailable = (cause: unknown) => new DesignError({ reason: "unavailable", cause });

/** Why the organizer cannot do that with its screens now, and what it can do. */
export class DesignScreenRefusal extends Schema.TaggedError<DesignScreenRefusal>()(
  "DesignScreenRefusal",
  { problem: Schema.String },
) {
  override get message(): string {
    return this.problem;
  }
}

const isRefusal = Schema.is(DesignScreenRefusal);
const screenError = (error: unknown) => (isRefusal(error) ? error : unavailable(error));

/** Compared without case: on macOS and Windows both names are one folder. */
function freeFolder(taken: Set<string>, base: string): string {
  let folder = base;
  for (let count = 2; taken.has(folder.toLowerCase()); count += 1) folder = `${base}-${count}`;
  taken.add(folder.toLowerCase());
  return folder;
}

const hasRound = (design: Pick<Design, "steps">, round: number) =>
  design.steps.some((step) => step._tag === "Round" && step.round === round);

const names = (screens: ReadonlyArray<Pick<DesignScreen, "name">>) =>
  screens.map(({ name }) => `“${name}”`).join(", ");

export class Designs extends Context.Service<
  Designs,
  {
    /** The designs now, then again after every change. */
    readonly subscribe: () => Stream.Stream<DesignsSnapshot, DesignError>;
    readonly create: (input: DesignCreateInput) => Effect.Effect<Design, DesignError>;
    readonly addStep: (input: DesignAddStepInput) => Effect.Effect<Design, DesignError>;
    /**
     * Moves variants' files into the design's `old/` folder, or back. Agents read the folder and
     * not the canvas, so only the move keeps drafts the user gave up on out of their context.
     */
    readonly setAside: (input: DesignSetAsideInput) => Effect.Effect<Design, DesignError>;
    /**
     * Records the rounds in a thread's design folder that nobody asked for on the canvas. Without
     * them the canvas shows no such page, and the next round it asks for overwrites them. A page
     * set aside that an agent wrote again is back on the canvas for the same reasons.
     */
    readonly recordUnaskedRounds: (threadId: ThreadId) => Effect.Effect<void, DesignError>;
    readonly review: (input: {
      readonly threadId: ThreadId;
      readonly runId: RunId | null;
      readonly criticism?: string;
    }) => Effect.Effect<
      { readonly criticisms: ReadonlyArray<string>; readonly saved: boolean },
      DesignError
    >;
    /** Opens the board of the thread that organizes it, or replaces its list of screens. */
    readonly setScreens: (input: {
      readonly threadId: ThreadId;
      readonly title: string;
      readonly screens: ReadonlyArray<Pick<DesignScreen, "name" | "purpose">>;
      readonly lead: string | null;
    }) => Effect.Effect<
      {
        readonly board: DesignBoard;
        /** The screen whose look the user still has to choose. */
        readonly awaiting: DesignScreen | null;
      },
      DesignError | DesignScreenRefusal
    >;
    /** What a sub about to be started for a screen is told, and the step that asks for. */
    readonly prepareScreen: (input: {
      readonly threadId: ThreadId;
      readonly screen: string;
      readonly task: string;
    }) => Effect.Effect<
      { readonly task: string; readonly step: DesignStep | null },
      DesignError | DesignScreenRefusal
    >;
    /** The sub that makes a screen from now on, with the steps of any sub before it. */
    readonly startScreen: (input: {
      readonly threadId: ThreadId;
      readonly screen: string;
      readonly childThreadId: ThreadId;
      readonly step: DesignStep | null;
    }) => Effect.Effect<void, DesignError>;
  }
>()("t3/design/Designs") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const reviewFolder = path.join(stateDir, "design");
  const reviewFile = path.join(reviewFolder, "DESIGN.md");
  const reviewLock = yield* Semaphore.make(1);
  const changes = yield* PubSub.sliding<void>(1);

  const list = Effect.fn("Designs.list")(function* () {
    const rows = yield* sql<DesignRow>`
      SELECT thread_id, folder, title, origin_thread_id, steps, created_at FROM fork_designs
      ORDER BY created_at DESC, rowid DESC LIMIT ${MAX_LISTED}
    `;
    const boards = yield* sql<BoardRow>`
      SELECT thread_id, title, folder, screens, lead, created_at FROM fork_design_boards
      ORDER BY created_at DESC, rowid DESC LIMIT ${MAX_LISTED}
    `;
    return {
      designs: yield* Effect.forEach(rows, designOf),
      boards: yield* Effect.forEach(boards, boardOf),
    };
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

  const takenFolders = Effect.fn("Designs.takenFolders")(function* () {
    const rows = yield* sql<{ readonly folder: string }>`
      SELECT folder FROM fork_designs UNION ALL SELECT folder FROM fork_design_boards
    `;
    return new Set(rows.map(({ folder }) => folder.toLowerCase()));
  });

  const readDesign = Effect.fn("Designs.readDesign")(function* (
    threadId: ThreadId,
    folder?: string,
  ) {
    const [row] = yield* sql<DesignRow>`
      SELECT thread_id, folder, title, origin_thread_id, steps, created_at FROM fork_designs
      WHERE thread_id = ${threadId} AND (${folder ?? null} IS NULL OR folder = ${folder ?? null})
      ORDER BY created_at DESC, rowid DESC LIMIT 1
    `;
    return row === undefined ? null : yield* designOf(row);
  });

  const readBoard = Effect.fn("Designs.readBoard")(function* (threadId: ThreadId) {
    const [row] = yield* sql<BoardRow>`
      SELECT thread_id, title, folder, screens, lead, created_at FROM fork_design_boards
      WHERE thread_id = ${threadId}
    `;
    return row === undefined ? null : yield* boardOf(row);
  });

  const awaitedLead = Effect.fn("Designs.awaitedLead")(function* (board: DesignBoard) {
    const lead = board.screens.find(({ name }) => name === board.lead);
    if (lead === undefined) return null;
    return designLead(
      board,
      lead.threadId === null ? null : yield* readDesign(lead.threadId, lead.folder),
    );
  });

  const isWorking = (threadId: ThreadId) =>
    sql`
      SELECT 1 FROM orchestration_v2_projection_runs
      WHERE thread_id = ${threadId}
        AND status IN ('preparing', 'queued', 'starting', 'running', 'waiting')
      LIMIT 1
    `.pipe(Effect.map((rows) => rows.length > 0));

  const create = Effect.fn("Designs.create")(
    function* (input: DesignCreateInput) {
      const design: Design = {
        threadId: input.threadId,
        folder: freeFolder(yield* takenFolders(), `design/${input.name}`),
        ...(input.title === undefined ? {} : { title: input.title }),
        originThreadId: input.originThreadId,
        steps: [],
        createdAt: DateTime.formatIso(yield* DateTime.now),
      };
      yield* sql`INSERT INTO fork_designs ${sql.insert({
        thread_id: design.threadId,
        folder: design.folder,
        title: design.title ?? null,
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
    function* ({ threadId, folder, step }: DesignAddStepInput) {
      const design = yield* readDesign(threadId, folder);
      if (design === null) return yield* new DesignError({ reason: "missing" });
      const steps = [...design.steps, step];
      yield* sql`
        UPDATE fork_designs SET steps = ${yield* encodeSteps(steps)} WHERE thread_id = ${threadId} AND folder = ${design.folder}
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

  /** The design's folder on disk; null while its thread has no workspace. */
  const folderOf = Effect.fn("Designs.folderOf")(function* (design: Design) {
    const [thread] = yield* sql<{ readonly cwd: string | null }>`
      SELECT COALESCE(
        json_extract(thread.payload_json, '$.worktreePath'), project.workspace_root
      ) AS cwd
      FROM orchestration_v2_projection_threads thread
      LEFT JOIN projection_projects project ON project.project_id = thread.project_id
      WHERE thread.thread_id = ${design.threadId}
    `;
    if (thread === undefined || thread.cwd === null) return null;
    return path.join(thread.cwd, design.folder);
  });

  const setAside = Effect.fn("Designs.setAside")(
    function* ({ threadId, folder: target, variants, aside }: DesignSetAsideInput) {
      const design = yield* readDesign(threadId, target);
      if (design === null) return yield* new DesignError({ reason: "missing" });
      const inUse = designVariantsInUse(design.steps);
      if (
        variants.some((variant) => inUse.has(designVariantName(variant))) &&
        (yield* isWorking(threadId))
      )
        return yield* new DesignError({ reason: "in-use" });
      const folder = yield* folderOf(design);
      if (folder === null) return yield* new DesignError({ reason: "missing" });
      const old = path.join(folder, DESIGN_OLD_FOLDER);
      if (aside) yield* fileSystem.makeDirectory(old, { recursive: true });
      yield* Effect.forEach(
        variants,
        (variant) => {
          const file = designVariantFile(variant);
          const [from, to] = aside ? [folder, old] : [old, folder];
          return fileSystem.rename(path.join(from, file), path.join(to, file)).pipe(
            // The agent never wrote it, or an earlier try moved it before another file failed.
            Effect.catchIf(
              (error) => error.reason._tag === "NotFound",
              () => Effect.void,
            ),
          );
        },
        { discard: true },
      );
      return yield* addStep({
        threadId,
        folder: design.folder,
        step: { _tag: "SetAside", variants, aside },
      });
    },
    Effect.mapError((error) => (error._tag === "DesignError" ? error : unavailable(error))),
  );

  /** What an agent wrote without a step: whole rounds, and pages the user had set aside. */
  const unrecordedPages = Effect.fn("Designs.unrecordedPages")(function* (design: Design) {
    const folder = yield* folderOf(design);
    if (folder === null) return { rounds: [], again: [] };
    const files = yield* fileSystem
      .readDirectory(folder)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    // A folder can be older than its design.
    const began = Date.parse(design.createdAt);
    const { aside } = designProgress(design.steps);
    const found = new Set<number>();
    const again: Array<DesignVariantRef> = [];
    for (const file of files) {
      const variant = readDesignVariantFile(file);
      if (variant === null) continue;
      if (aside.has(designVariantName(variant))) again.push(variant);
      const { round } = variant;
      if (found.has(round) || hasRound(design, round)) continue;
      const info = yield* Effect.option(fileSystem.stat(path.join(folder, file)));
      const written = Option.flatMap(info, ({ mtime }) => mtime);
      if (Option.isSome(written) && written.value.getTime() >= began) found.add(round);
    }
    return { rounds: [...found].toSorted((a, b) => a - b), again };
  });

  /** The requested run, or the latest one. An agent's task is never the user's own words. */
  const latestWords = Effect.fn("Designs.latestWords")(function* (
    threadId: ThreadId,
    runId?: RunId,
  ) {
    const [message] = yield* sql<{ readonly text: string | null; readonly author: string | null }>`
      SELECT
        json_extract(message.payload_json, '$.text') AS text,
        json_extract(message.payload_json, '$.createdBy') AS author
      FROM orchestration_v2_projection_runs run
      JOIN orchestration_v2_projection_messages message
        ON message.message_id = json_extract(run.payload_json, '$.userMessageId')
      WHERE run.thread_id = ${threadId} AND run.status <> 'queued' AND message.role = 'user'
        ${runId === undefined ? sql`` : sql`AND run.run_id = ${runId}`}
      ORDER BY run.ordinal DESC LIMIT 1
    `;
    return message?.author === "user" ? message.text : null;
  });

  const review: Designs["Service"]["review"] = Effect.fn("Designs.review")(
    function* ({ threadId, runId, criticism }) {
      const [canvas] = yield* sql`SELECT 1 FROM fork_designs WHERE thread_id = ${threadId} LIMIT 1`;
      if (canvas === undefined) return yield* new DesignError({ reason: "missing" });

      // Only a literal excerpt of this user's words may cross into another design. The
      // prepared prompt, selected page text and a parent agent's task are not feedback.
      const source = criticism && runId ? yield* latestWords(threadId, runId) : null;
      const words = source === null ? "" : (readDesignMessage(source)?.words ?? source);
      const text = yield* fileSystem.readFileString(reviewFile).pipe(
        Effect.catchIf(
          (error) => error.reason._tag === "NotFound",
          () => Effect.succeed(""),
        ),
      );
      const entries = new Set(
        text
          .split(/\r?\n/u)
          .filter((line) => line.startsWith("- "))
          .map((line) => line.slice(2).trim()),
      );
      const saved = criticism !== undefined && words.includes(criticism) && !entries.has(criticism);
      if (saved) {
        if (!text) yield* fileSystem.makeDirectory(reviewFolder, { recursive: true });
        const prefix = !text ? REVIEW_HEADER : text.endsWith("\n") ? "" : "\n";
        yield* fileSystem.writeFileString(reviewFile, `${prefix}- ${criticism}\n`, {
          flag: "a",
          mode: 0o600,
        });
        entries.add(criticism);
      }
      return { criticisms: [...entries].slice(-24), saved };
    },
    reviewLock.withPermits(1),
    Effect.mapError((error) => (error._tag === "DesignError" ? error : unavailable(error))),
  );

  const recordPages = Effect.fn("Designs.recordPages")(function* (design: Design) {
    const { threadId } = design;
    const { rounds, again } = yield* unrecordedPages(design);
    if (rounds.length === 0 && again.length === 0) return;
    const words = rounds.length === 0 ? null : yield* latestWords(threadId);
    yield* sql.withTransaction(
      Effect.gen(function* () {
        const current = yield* readDesign(threadId, design.folder);
        if (current === null) return;
        const steps: ReadonlyArray<DesignStep> = [
          ...current.steps,
          ...(again.length === 0
            ? []
            : [{ _tag: "SetAside" as const, variants: again, aside: false }]),
          ...rounds
            .filter((round) => !hasRound(current, round))
            // An earlier one came from other words.
            .map((round) => designUnaskedRound(round, round === rounds.at(-1) ? words : null)),
        ];
        yield* sql`
          UPDATE fork_designs SET steps = ${yield* encodeSteps(steps)} WHERE thread_id = ${threadId} AND folder = ${current.folder}
        `;
      }),
    );
    yield* PubSub.publish(changes, undefined);
  });

  const recordUnaskedRounds: Designs["Service"]["recordUnaskedRounds"] = Effect.fn(
    "Designs.recordUnaskedRounds",
  )(function* (threadId) {
    const rows = yield* sql<DesignRow>`
      SELECT thread_id, folder, title, origin_thread_id, steps, created_at FROM fork_designs
      WHERE thread_id = ${threadId} ORDER BY created_at DESC, rowid DESC LIMIT ${MAX_LISTED}
    `;
    for (const row of rows) yield* recordPages(yield* designOf(row));
  }, Effect.mapError(unavailable));

  const setScreens: Designs["Service"]["setScreens"] = Effect.fn("Designs.setScreens")(
    function* ({ threadId, title, screens, lead }) {
      const listed = new Set(screens.map(({ name }) => name));
      if (listed.size < screens.length)
        return yield* new DesignScreenRefusal({ problem: "Give each screen its own name." });
      if (lead !== null && !listed.has(lead))
        return yield* new DesignScreenRefusal({
          problem: `\`lead\` must be one of the screens: ${names(screens)}.`,
        });
      const currentDesign = yield* readDesign(threadId);
      if (currentDesign !== null && !currentDesign.steps.some((step) => step._tag === "HandOff"))
        return yield* new DesignScreenRefusal({
          problem:
            "This thread has an unfinished single-page design. Ask the user to hand it off first or request the screens in another conversation.",
        });
      const known = yield* readBoard(threadId);
      const taken = yield* takenFolders();
      const folder = known?.folder ?? freeFolder(taken, `design/${designFolderName(title)}`);
      for (const screen of known?.screens ?? []) taken.add(screen.folder.toLowerCase());
      const board: DesignBoard = {
        threadId,
        title,
        folder,
        screens: screens.map(({ name, purpose }): DesignScreen => {
          const kept = known?.screens.find((screen) => screen.name === name);
          return kept === undefined
            ? {
                name,
                purpose,
                folder: freeFolder(taken, `${folder}/${designFolderName(name)}`),
                threadId: null,
              }
            : { ...kept, purpose };
        }),
        lead,
        createdAt: known?.createdAt ?? DateTime.formatIso(yield* DateTime.now),
      };
      const row = {
        title: board.title,
        folder: board.folder,
        screens: yield* encodeScreens(board.screens),
        lead: board.lead,
      };
      yield* known === null
        ? sql`INSERT INTO fork_design_boards ${sql.insert({
            ...row,
            thread_id: board.threadId,
            created_at: board.createdAt,
          })}`
        : sql`UPDATE fork_design_boards SET ${sql.update(row)} WHERE thread_id = ${threadId}`;
      return { board, awaiting: yield* awaitedLead(board) };
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.mapError(screenError)),
    Effect.tap(() => PubSub.publish(changes, undefined)),
  );

  const prepareScreen: Designs["Service"]["prepareScreen"] = Effect.fn("Designs.prepareScreen")(
    function* ({ threadId, screen: name, task }) {
      const board = yield* readBoard(threadId);
      if (board === null)
        return yield* new DesignScreenRefusal({
          problem: "This thread has no design canvas. Open one with `t3_design_screens` first.",
        });
      const screen = board.screens.find((candidate) => candidate.name === name);
      if (screen === undefined)
        return yield* new DesignScreenRefusal({
          problem: `The canvas has no screen “${name}”. It has ${names(board.screens)}.`,
        });
      if (screen.threadId !== null && (yield* isWorking(screen.threadId)))
        return yield* new DesignScreenRefusal({
          problem: `The sub of “${name}” (thread ${screen.threadId}) is still working on it. To change what it does, send it a message with its \`taskId\`.`,
        });
      const awaiting = yield* awaitedLead(board);
      if (awaiting !== null && awaiting.name !== name)
        return yield* new DesignScreenRefusal({
          problem: `“${name}” follows the look of “${awaiting.name}”, which the user has not chosen on the canvas yet. ${awaiting.threadId === null ? `Start “${awaiting.name}” first, then wait for their choice.` : "Wait for their choice: end your turn."} If they said to go ahead without choosing, call \`t3_design_screens\` again without \`lead\`.`,
        });
      const earlier =
        screen.threadId === null ? null : yield* readDesign(screen.threadId, screen.folder);
      return designScreenTask({
        board,
        screen,
        steps: earlier?.steps ?? [],
        led: awaiting === null,
        task,
      });
    },
    Effect.mapError(screenError),
  );

  const startScreen: Designs["Service"]["startScreen"] = Effect.fn("Designs.startScreen")(
    function* ({ threadId, screen: name, childThreadId, step }) {
      const board = yield* readBoard(threadId);
      const screen = board?.screens.find((candidate) => candidate.name === name);
      // A retried call finds the sub it already started.
      if (board === null || screen === undefined || screen.threadId === childThreadId) return;
      const earlier =
        screen.threadId === null ? null : yield* readDesign(screen.threadId, screen.folder);
      if (screen.threadId !== null)
        yield* sql`DELETE FROM fork_designs WHERE thread_id = ${screen.threadId} AND folder = ${screen.folder}`;
      const steps = [...(earlier?.steps ?? []), ...(step === null ? [] : [step])];
      yield* sql`INSERT INTO fork_designs ${sql.insert({
        thread_id: childThreadId,
        folder: screen.folder,
        title: null,
        origin_thread_id: threadId,
        steps: yield* encodeSteps(steps),
        created_at: DateTime.formatIso(yield* DateTime.now),
      })}`;
      const screens = board.screens.map((candidate) =>
        candidate === screen ? { ...screen, threadId: childThreadId } : candidate,
      );
      yield* sql`
        UPDATE fork_design_boards SET screens = ${yield* encodeScreens(screens)}
        WHERE thread_id = ${threadId}
      `;
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.mapError(unavailable)),
    Effect.tap(() => PubSub.publish(changes, undefined)),
  );

  return Designs.of({
    subscribe,
    create,
    addStep,
    setAside,
    recordUnaskedRounds,
    review,
    setScreens,
    prepareScreen,
    startScreen,
  });
});

export const layer = Layer.effect(Designs, make);

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { DesignStep } from "@t3tools/contracts/designs";
import { designRequest } from "@t3tools/shared/designStudio";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as Designs from "./Designs.ts";

const runsTable = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return (thread: string, status: string) =>
    sql`INSERT INTO orchestration_v2_projection_runs ${sql.insert({
      run_id: `run-${thread}`,
      thread_id: thread,
      ordinal: 1,
      status,
      provider: "claudeAgent",
      requested_at: "2026-12-23T00:00:00.000Z",
      payload_json: "{}",
    })}`;
});

const layer = Designs.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-designs-" })),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provideMerge(NodeServices.layer),
);

const AT = "2026-12-23T00:00:00.000Z";

/** The rows a thread has in a project whose folder is `root`. */
const addThread = Effect.fn("addThread")(function* (threadId: ThreadId, root: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO projection_projects ${sql.insert({
    project_id: "project",
    title: "Project",
    workspace_root: root,
    scripts_json: "[]",
    created_at: AT,
    updated_at: AT,
  })}`;
  yield* sql`INSERT INTO orchestration_v2_projection_threads ${sql.insert({
    thread_id: threadId,
    project_id: "project",
    title: "Thread",
    default_provider: "claudeAgent",
    runtime_mode: "full-access",
    interaction_mode: "default",
    created_at: AT,
    updated_at: AT,
    payload_json: JSON.stringify({ worktreePath: null }),
  })}`;
});

const input = (thread: string, name = "pricing-page") => ({
  threadId: ThreadId.make(thread),
  name,
  originThreadId: null,
});

it.effect("gives each design its own folder, whatever the case of its name", () =>
  Effect.gen(function* () {
    const designs = yield* Designs.Designs;
    const first = yield* designs.create(input("one"));
    const second = yield* designs.create(input("two", "Pricing-Page"));
    const third = yield* designs.create(input("three"));
    expect([first.folder, second.folder, third.folder]).toEqual([
      "design/pricing-page",
      "design/Pricing-Page-2",
      "design/pricing-page-3",
    ]);
  }).pipe(Effect.provide(layer)),
);

it.effect("sends the list again after each change, newest design first", () =>
  Effect.gen(function* () {
    const designs = yield* Designs.Designs;
    yield* designs.create(input("one"));
    const lists = yield* designs.subscribe().pipe(
      Stream.map((snapshot) =>
        snapshot.designs.map(({ threadId, steps }) => [threadId, steps.map(({ _tag }) => _tag)]),
      ),
      Stream.take(3),
      Stream.runCollect,
      Effect.forkChild({ startImmediately: true }),
    );
    yield* TestClock.adjust("1 minute");
    yield* designs.create(input("two", "landing"));
    yield* TestClock.adjust("1 minute");
    yield* designs.addStep({
      threadId: ThreadId.make("one"),
      step: { _tag: "Round", round: 1, from: "brief", letters: [], words: "" },
    });
    const last = (yield* Fiber.join(lists)).at(-1);
    expect(last).toEqual([
      ["two", []],
      ["one", ["Round"]],
    ]);
  }).pipe(Effect.provide(layer)),
);

it.effect("keeps steps in order and refuses one for a thread without a design", () =>
  Effect.gen(function* () {
    const designs = yield* Designs.Designs;
    const threadId = ThreadId.make("one");
    yield* designs.create(input("one"));
    yield* designs.addStep({
      threadId,
      step: { _tag: "Round", round: 1, from: "brief", letters: [], words: "" },
    });
    const design = yield* designs.addStep({
      threadId,
      step: { _tag: "Pick", round: 1, letter: "B" },
    });
    expect(design.steps.map(({ _tag }) => _tag)).toEqual(["Round", "Pick"]);
    const error = yield* designs
      .addStep({ threadId: ThreadId.make("other"), step: { _tag: "HandOff" } })
      .pipe(Effect.flip);
    expect(error.reason).toBe("missing");
  }).pipe(Effect.provide(layer)),
);

it.effect("shares only quoted user criticism across designs and respects manual removal", () =>
  Effect.gen(function* () {
    const designs = yield* Designs.Designs;
    const sql = yield* SqlClient.SqlClient;
    const fs = yield* FileSystem.FileSystem;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const file = `${stateDir}/design/DESIGN.md`;
    const threadId = ThreadId.make("one");
    const runId = RunId.make("run");
    const criticism = "同一行放五个亮色标签，抢了标题的注意力";
    const review = (quote: string) => designs.review({ threadId, runId, criticism: quote });
    expect((yield* review(criticism).pipe(Effect.flip)).reason).toBe("missing");
    const design = yield* designs.create(input("one"));
    const { message } = designRequest(design, {
      type: "edit",
      change: "words",
      words: `喜欢这个字体，但${criticism}。`,
      parts: [{ selector: "h1", tag: "<h1>", text: "Page content" }],
    });
    yield* sql`INSERT INTO orchestration_v2_projection_runs ${sql.insert({
      run_id: runId,
      thread_id: threadId,
      ordinal: 1,
      status: "running",
      provider: "codex",
      requested_at: AT,
      payload_json: JSON.stringify({ userMessageId: "message" }),
    })}`;
    yield* sql`INSERT INTO orchestration_v2_projection_messages ${sql.insert({
      message_id: "message",
      thread_id: threadId,
      role: "user",
      streaming: 0,
      created_at: AT,
      updated_at: AT,
      payload_json: JSON.stringify({ text: message, createdBy: "user" }),
    })}`;
    expect((yield* review("Page content")).saved).toBe(false);
    expect((yield* review("never use labels")).saved).toBe(false);
    expect((yield* review("Keep my values")).saved).toBe(false);
    expect(yield* fs.exists(file)).toBe(false);
    const results = yield* Effect.all([review(criticism), review(criticism)], { concurrency: 2 });
    expect(results.filter((result) => result.saved)).toHaveLength(1);
    const contents = yield* fs.readFileString(file);
    expect(contents).toContain(`## Do's and Don'ts\n\n- ${criticism}\n`);
    expect(contents).not.toContain("喜欢这个字体");
    const other = yield* designs.create(input("two"));
    const read = designs.review({ threadId: other.threadId, runId: null });
    expect((yield* read).criticisms).toEqual([criticism]);
    yield* fs.remove(file);
    expect((yield* read).criticisms).toEqual([]);
    yield* sql`UPDATE orchestration_v2_projection_messages SET payload_json = ${JSON.stringify({ text: message, createdBy: "agent" })}`;
    expect((yield* review(criticism)).saved).toBe(false);
  }).pipe(Effect.provide(layer)),
);

it.effect("keeps the pages of a round the user asked for in the conversation", () =>
  Effect.gen(function* () {
    const designs = yield* Designs.Designs;
    const sql = yield* SqlClient.SqlClient;
    const fileSystem = yield* FileSystem.FileSystem;
    const root = yield* fileSystem.makeTempDirectoryScoped();
    const threadId = ThreadId.make("one");
    yield* addThread(threadId, root);
    yield* sql`INSERT INTO orchestration_v2_projection_runs ${sql.insert({
      run_id: "run",
      thread_id: threadId,
      ordinal: 1,
      status: "running",
      provider: "claudeAgent",
      requested_at: AT,
      payload_json: JSON.stringify({ userMessageId: "message" }),
    })}`;
    yield* sql`INSERT INTO orchestration_v2_projection_messages ${sql.insert({
      message_id: "message",
      thread_id: threadId,
      role: "user",
      streaming: 0,
      created_at: AT,
      updated_at: AT,
      payload_json: JSON.stringify({ text: "Much simpler, please", createdBy: "user" }),
    })}`;

    yield* TestClock.setTime(Date.parse(AT));
    const { folder } = yield* designs.create(input("one"));
    yield* designs.addStep({
      threadId,
      step: { _tag: "Round", round: 1, from: "brief", letters: [], words: "" },
    });
    yield* fileSystem.makeDirectory(`${root}/${folder}`, { recursive: true });
    const write = (file: string, written: string) => {
      const path = `${root}/${folder}/${file}`;
      const date = DateTime.toDateUtc(DateTime.makeUnsafe(written));
      return Effect.andThen(
        fileSystem.writeFileString(path, "<p></p>"),
        fileSystem.utimes(path, date, date),
      );
    };
    yield* write("round-1.a.html", "2026-12-23T00:01:00.000Z");
    yield* write("round-2.a.html", "2026-12-23T00:02:00.000Z");
    // Left there by an earlier design in the same folder.
    yield* write("round-3.a.html", "2026-12-01T00:00:00.000Z");
    yield* designs.recordUnaskedRounds(threadId);
    yield* designs.recordUnaskedRounds(threadId);

    const snapshot = Option.getOrThrow(yield* designs.subscribe().pipe(Stream.runHead));
    const [design] = snapshot.designs;
    expect(design?.steps).toMatchObject([
      { round: 1, from: "brief" },
      { round: 2, from: "words", words: "Much simpler, please", unasked: true },
    ]);
    const next = designRequest(design!, { type: "round", from: "fresh" });
    expect(next.step).toMatchObject({ round: 3 });
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("moves drafts out of the folder and back, but none a working agent reads", () =>
  Effect.gen(function* () {
    const designs = yield* Designs.Designs;
    const sql = yield* SqlClient.SqlClient;
    const addRun = yield* runsTable;
    const fileSystem = yield* FileSystem.FileSystem;
    const root = yield* fileSystem.makeTempDirectoryScoped();
    const threadId = ThreadId.make("one");
    yield* addThread(threadId, root);
    const { folder } = yield* designs.create(input("one"));
    for (const step of [
      { _tag: "Round", round: 1, from: "brief", letters: [], words: "" },
      { _tag: "Round", round: 2, from: "fresh", letters: [], words: "" },
      {
        _tag: "Round",
        round: 3,
        from: "near",
        letters: [],
        sources: [{ round: 2, letter: "B" }],
        words: "",
      },
    ] satisfies ReadonlyArray<DesignStep>)
      yield* designs.addStep({ threadId, step });
    yield* fileSystem.makeDirectory(`${root}/${folder}`, { recursive: true });
    const write = (file: string) =>
      fileSystem.writeFileString(`${root}/${folder}/${file}`, `<p>${file}</p>`);
    yield* Effect.forEach(["round-1.a.html", "round-1.b.html", "round-2.b.html"], write);
    const files = fileSystem
      .readDirectory(`${root}/${folder}`, { recursive: true })
      .pipe(Effect.map((names) => names.filter((name) => name.endsWith(".html")).toSorted()));
    const move = (aside: boolean, ...variants: ReadonlyArray<readonly [number, string]>) =>
      designs.setAside({
        threadId,
        variants: variants.map(([round, letter]) => ({ round, letter })),
        aside,
      });

    yield* addRun("one", "running");
    // `1C` was never written, and gives up its place all the same.
    const moved = yield* move(true, [1, "A"], [1, "B"], [1, "C"]);
    expect(yield* files).toEqual(["old/round-1.a.html", "old/round-1.b.html", "round-2.b.html"]);
    expect(designRequest(moved, { type: "round", from: "fresh" }).step).toMatchObject({ round: 4 });
    const busy = yield* move(true, [2, "B"]).pipe(Effect.flip);
    expect(busy.reason).toBe("in-use");
    yield* sql`UPDATE orchestration_v2_projection_runs SET status = 'completed'`;
    yield* move(true, [2, "B"]);
    yield* move(false, [1, "A"]);
    expect(yield* files).toEqual(["old/round-1.b.html", "old/round-2.b.html", "round-1.a.html"]);

    // An agent told to change an old draft writes it where drafts belong.
    yield* write("round-1.b.html");
    yield* designs.recordUnaskedRounds(threadId);
    const snapshot = Option.getOrThrow(yield* designs.subscribe().pipe(Stream.runHead));
    expect(snapshot.designs[0]?.steps.at(-1)).toEqual({
      _tag: "SetAside",
      variants: [{ round: 1, letter: "B" }],
      aside: false,
    });
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

const organizer = ThreadId.make("organizer");
const screens = [
  { name: "登录", purpose: "Sign in" },
  { name: "列表", purpose: "Browse articles" },
];

it.effect("holds the other screens back until the user chose the look of the lead", () =>
  Effect.gen(function* () {
    const designs = yield* Designs.Designs;
    const first = yield* designs.setScreens({
      threadId: organizer,
      title: "Reading app",
      screens,
      lead: "列表",
    });
    expect(first.awaiting?.name).toBe("列表");
    expect(first.board.screens.map(({ folder }) => folder)).toEqual([
      "design/reading-app/登录",
      "design/reading-app/列表",
    ]);

    const early = yield* designs
      .prepareScreen({ threadId: organizer, screen: "登录", task: "Email and password." })
      .pipe(Effect.flip);
    expect(early.message).toContain("the user has not chosen");

    const lead = yield* designs.prepareScreen({
      threadId: organizer,
      screen: "列表",
      task: "A list of saved articles.",
    });
    expect(lead.step).toMatchObject({ _tag: "Round", round: 1 });
    expect(lead.task).toContain("`design/reading-app/列表/round-1.c.html`");
    const listThread = ThreadId.make("list-sub");
    yield* designs.startScreen({
      threadId: organizer,
      screen: "列表",
      childThreadId: listThread,
      step: lead.step,
    });
    yield* designs.addStep({
      threadId: listThread,
      step: { _tag: "Pick", round: 1, letter: "B" },
    });

    const follower = yield* designs.prepareScreen({
      threadId: organizer,
      screen: "登录",
      task: "Email and password.",
    });
    expect(follower.step).toBeNull();
    expect(follower.task).toContain("Email and password.");
    expect(follower.task).toContain("the set in `design/reading-app/列表/design.html`");
    expect(follower.task).toContain("write `design/reading-app/登录/design.html`");
  }).pipe(Effect.provide(layer)),
);

it.effect("keeps a screen's sub when the list changes, and hands its steps to the next sub", () =>
  Effect.gen(function* () {
    const designs = yield* Designs.Designs;
    const addRun = yield* runsTable;
    yield* designs.setScreens({ threadId: organizer, title: "Reading app", screens, lead: "列表" });
    const start = (childThreadId: ThreadId, step: DesignStep | null) =>
      designs.startScreen({ threadId: organizer, screen: "列表", childThreadId, step });
    const round = { _tag: "Round", round: 1, from: "brief", letters: [], words: "" } as const;
    const firstSub = ThreadId.make("first-sub");
    yield* start(firstSub, round);
    // A call repeated after a lost reply reports the same sub again.
    yield* start(firstSub, round);

    yield* addRun("first-sub", "running");
    const busy = yield* designs
      .prepareScreen({ threadId: organizer, screen: "列表", task: "Again." })
      .pipe(Effect.flip);
    expect(busy.message).toContain("still working");
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE orchestration_v2_projection_runs SET status = 'failed'`;
    const again = yield* designs.prepareScreen({
      threadId: organizer,
      screen: "列表",
      task: "Again.",
    });
    expect(again.task).toContain("An earlier thread worked on this screen.");
    expect(again.step).toMatchObject({ _tag: "Round", round: 2 });
    yield* start(ThreadId.make("second-sub"), again.step);

    const changed = yield* designs.setScreens({
      threadId: organizer,
      title: "Reading app",
      screens: [{ name: "设置", purpose: "" }, screens[1]!],
      lead: null,
    });
    expect(changed.awaiting).toBeNull();
    expect(changed.board.screens.map(({ name, threadId }) => [name, threadId])).toEqual([
      ["设置", null],
      ["列表", "second-sub"],
    ]);
    const snapshot = yield* designs.subscribe().pipe(Stream.runHead);
    expect(Option.getOrThrow(snapshot)).toMatchObject({
      boards: [{ threadId: "organizer", folder: "design/reading-app" }],
      designs: [
        {
          threadId: "second-sub",
          originThreadId: "organizer",
          folder: "design/reading-app/列表",
          steps: [{ round: 1 }, { round: 2 }],
        },
      ],
    });
  }).pipe(Effect.provide(layer)),
);

it.effect("keeps steps with their design when a thread starts another one", () =>
  Effect.gen(function* () {
    const designs = yield* Designs.Designs;
    const threadId = ThreadId.make("one");
    const first = yield* designs.create({
      threadId,
      name: "pricing-page",
      title: "Pricing page",
      originThreadId: null,
    });
    yield* designs.addStep({
      threadId,
      step: { _tag: "Round", round: 1, from: "brief", letters: [], words: "" },
    });
    yield* designs.addStep({ threadId, step: { _tag: "HandOff" } });
    yield* TestClock.adjust("1 minute");
    const second = yield* designs.create({
      threadId,
      name: "pricing-page",
      title: "Checkout modal",
      originThreadId: null,
    });
    const updated = yield* designs.addStep({
      threadId,
      step: { _tag: "Round", round: 1, from: "brief", letters: [], words: "" },
    });
    expect([first.folder, second.folder]).toEqual(["design/pricing-page", "design/pricing-page-2"]);
    expect([first.title, updated.title]).toEqual(["Pricing page", "Checkout modal"]);
    yield* designs.addStep({
      threadId,
      folder: first.folder,
      step: { _tag: "Pick", round: 1, letter: "A" },
    });
    const wrongThread = yield* designs
      .addStep({
        threadId: ThreadId.make("other"),
        folder: first.folder,
        step: { _tag: "HandOff" },
      })
      .pipe(Effect.flip);
    expect(wrongThread.reason).toBe("missing");
    const snapshot = Option.getOrThrow(yield* designs.subscribe().pipe(Stream.runHead));
    expect(snapshot.designs.map(({ folder, steps }) => [folder, steps.length])).toEqual([
      ["design/pricing-page-2", 1],
      ["design/pricing-page", 3],
    ]);
  }).pipe(Effect.provide(layer)),
);

it.effect("refuses a canvas in a thread that makes one page, and names it cannot tell apart", () =>
  Effect.gen(function* () {
    const designs = yield* Designs.Designs;
    yield* designs.create(input("one"));
    const set = (threadId: ThreadId, names: ReadonlyArray<string>, lead: string | null) =>
      designs
        .setScreens({
          threadId,
          title: "App",
          screens: names.map((name) => ({ name, purpose: "" })),
          lead,
        })
        .pipe(
          Effect.flip,
          Effect.map(({ message }) => message),
        );
    expect(yield* set(ThreadId.make("one"), ["A", "B"], null)).toContain("another conversation");
    yield* designs.addStep({ threadId: ThreadId.make("one"), step: { _tag: "HandOff" } });
    const afterHandOff = yield* designs.setScreens({
      threadId: ThreadId.make("one"),
      title: "App",
      screens: [
        { name: "A", purpose: "" },
        { name: "B", purpose: "" },
      ],
      lead: null,
    });
    expect(afterHandOff.board.screens.map(({ name }) => name)).toEqual(["A", "B"]);
    expect(yield* set(organizer, ["A", "A"], null)).toContain("its own name");
    expect(yield* set(organizer, ["A", "B"], "C")).toContain("one of the screens");
    const missing = yield* designs
      .prepareScreen({ threadId: organizer, screen: "A", task: "x" })
      .pipe(Effect.flip);
    expect(missing.message).toContain("t3_design_screens");
  }).pipe(Effect.provide(layer)),
);

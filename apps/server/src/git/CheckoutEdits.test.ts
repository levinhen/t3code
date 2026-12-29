import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { EventId, MessageId, ProjectId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2AppThread, OrchestrationV2ConversationMessage, OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as PersistenceFixtures from "../../testkit/PersistenceFixtures.ts";
import { makePersistenceLayers } from "../../testkit/PersistenceLayers.ts";
import * as ServerConfig from "../config.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as CheckoutEdits from "./CheckoutEdits.ts";

const layerTest = CheckoutEdits.layer.pipe(
  Layer.provideMerge(GitVcsDriver.layer),
  Layer.provideMerge(ProjectStore.layer),
  Layer.provideMerge(makePersistenceLayers().layerAll),
  Layer.provideMerge(
    ServerConfig.layerTest(process.cwd(), { prefix: "t3-checkout-edits-" }).pipe(
      Layer.provide(NodeServices.layer),
    ),
  ),
  Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
);

const projectId = ProjectId.make("project:shared");
const alice = ThreadId.make("alice");
const bob = ThreadId.make("bob");

/** One project checkout with committed `a.ts` to `d.ts`, and two threads working in it. */
const sharedCheckout = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const eventSink = yield* EventSink.EventSinkV2;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const edits = yield* CheckoutEdits.CheckoutEdits;
  const tmp = yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-checkout-edits-" }),
  );
  const repo = path.join(tmp, "repo");
  // The disk stamps files with its own time, so the test's clock starts there.
  const diskTime = Effect.gen(function* () {
    const probe = path.join(tmp, "probe");
    yield* fileSystem.writeFileString(probe, "");
    return Option.getOrThrow((yield* fileSystem.stat(probe)).mtime).getTime();
  });
  yield* TestClock.setTime(yield* diskTime);
  const run = (...args: ReadonlyArray<string>) =>
    git
      .execute({ operation: "test", cwd: repo, args })
      .pipe(Effect.map((result) => result.stdout.trim()));
  const put = (file: string, text: string) =>
    fileSystem
      .makeDirectory(path.dirname(path.join(repo, file)), { recursive: true })
      .pipe(Effect.andThen(fileSystem.writeFileString(path.join(repo, file), text)));
  const commitAll = Effect.andThen(run("add", "-A"), run("commit", "-m", "commit"));
  yield* fileSystem.makeDirectory(repo);
  yield* run("init", "-b", "main");
  yield* run("config", "user.email", "edits@example.test");
  yield* run("config", "user.name", "Edits");
  for (const name of ["a", "b", "c", "d"]) yield* put(`${name}.ts`, `${name}\n`);
  yield* put(".gitignore", "dist/\n");
  yield* commitAll;

  const createdAt = "2026-12-01T00:00:00.000Z";
  yield* projectStore.apply({
    sequence: 1,
    eventId: EventId.make("seed:project"),
    aggregateKind: "project",
    aggregateId: projectId,
    occurredAt: createdAt,
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    type: "project.created",
    payload: {
      projectId,
      title: "Project",
      workspaceRoot: repo,
      defaultModelSelection: null,
      scripts: [],
      createdAt,
      updatedAt: createdAt,
    },
  });

  let count = 0;
  const thread = Effect.fnUntraced(function* (
    id: ThreadId,
    overrides: Partial<OrchestrationV2AppThread> = {},
  ) {
    const now = yield* DateTime.now;
    yield* eventSink.write({
      events: [
        PersistenceFixtures.threadCreatedEvent(
          `thread:${id}`,
          PersistenceFixtures.makeThread(id, now, {
            projectId,
            title: `Work of ${id}`,
            ...overrides,
          }),
        ),
      ],
    });
  });
  /** Starts a run of `threadId` for a message from `source`; the user by default. */
  const send = Effect.fnUntraced(function* (
    threadId: ThreadId,
    source: Partial<OrchestrationV2ConversationMessage> = {},
  ) {
    const now = yield* DateTime.now;
    const ordinal = ++count;
    const runId = RunId.make(`run:${ordinal}`);
    const messageId = MessageId.make(`message:${runId}`);
    yield* eventSink.write({
      events: [
        PersistenceFixtures.messageUpdatedEvent(
          `message:${ordinal}`,
          PersistenceFixtures.makeMessage(threadId, messageId, now, {
            role: "user",
            runId,
            ...source,
          }),
        ),
        PersistenceFixtures.runEvent(
          `run:${ordinal}`,
          "run.created",
          PersistenceFixtures.makeRun(threadId, runId, now, {
            ordinal,
            status: "running",
            userMessageId: messageId,
          }),
        ),
      ],
    });
  });
  const finished = Effect.fnUntraced(function* (
    threadId: ThreadId,
    content:
      | { readonly type: "file_change"; readonly fileName: string }
      | { readonly type: "command_execution"; readonly input: string; readonly output: string },
  ) {
    const now = DateTime.makeUnsafe(yield* diskTime);
    const id = TurnItemId.make(`item:${++count}`);
    const {
      toolName: _toolName,
      input: _input,
      output: _output,
      ...base
    } = PersistenceFixtures.makeDynamicToolItem(threadId, id, now);
    const item: OrchestrationV2TurnItem = { ...base, ...content };
    yield* eventSink.write({
      events: [PersistenceFixtures.turnItemUpdatedEvent(`item:${count}`, item)],
    });
    yield* edits.recordTurnItem(item);
  });
  const ask = (threadId: ThreadId, ...files: ReadonlyArray<string>) =>
    edits.beforeWrite({ threadId, cwd: repo, files });
  /** An edit by the thread's file tool, which must be allowed. */
  const edit = Effect.fnUntraced(function* (threadId: ThreadId, file: string, text = threadId) {
    assert.deepEqual(yield* ask(threadId, file), { type: "allow" });
    yield* put(file, `${text}\n`);
    yield* finished(threadId, { type: "file_change", fileName: path.join(repo, file) });
  });
  const askCommand = (threadId: ThreadId, command: string) =>
    edits.beforeWrite({ threadId, cwd: repo, command });

  yield* thread(alice);
  yield* thread(bob);
  yield* send(alice);
  yield* send(bob);
  return {
    tmp,
    repo,
    edits,
    run,
    put,
    commitAll,
    thread,
    send,
    finished,
    ask,
    edit,
    askCommand,
  };
});

const messageOf = (verdict: { readonly type: string; readonly message?: string }) => {
  assert.notStrictEqual(verdict.type, "allow");
  return verdict.message ?? "";
};

describe("CheckoutEdits.beforeWrite", () => {
  it.effect("stops a thread once a turn, naming everybody else's uncommitted files", () =>
    Effect.gen(function* () {
      const { edit, ask, put, send } = yield* sharedCheckout;
      yield* edit(alice, "a.ts");
      yield* edit(alice, "lib/new.ts");
      yield* put("c.ts", "by hand\n");
      yield* edit(bob, "b.ts");

      const stopped = yield* ask(bob, "a.ts");
      assert.strictEqual(stopped.type, "refuse");
      const message = messageOf(stopped);
      assert.include(
        message,
        '- "Work of alice" (working now, thread alice): `a.ts`, `lib/new.ts`',
      );
      assert.match(message, /- unknown source \(.*\): `c\.ts`/);
      assert.include(message, "t3_worktree_handoff");
      assert.notInclude(message, "b.ts");
      // Sent in the same batch as the stopped call, before the agent read the answer.
      assert.strictEqual((yield* ask(bob, "c.ts")).type, "refuse");

      yield* TestClock.adjust("5 seconds");
      assert.deepEqual(yield* ask(bob, "a.ts"), { type: "allow" });
      assert.deepEqual(yield* ask(bob, "c.ts"), { type: "allow" });

      // A wake continues the user's turn; the user's next message starts another.
      yield* send(bob, { createdBy: "agent", creationSource: "provider" });
      yield* edit(alice, "d.ts");
      assert.deepEqual(yield* ask(bob, "lib/new.ts"), { type: "allow" });
      yield* send(bob);
      assert.strictEqual((yield* ask(bob, "d.ts")).type, "refuse");
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("lets a thread keep editing its own files, and forgets edits once committed", () =>
    Effect.gen(function* () {
      const { edit, ask, put, commitAll } = yield* sharedCheckout;
      yield* edit(alice, "a.ts");
      yield* edit(alice, "a.ts", "again");
      yield* commitAll;
      yield* edit(bob, "a.ts");
      yield* commitAll;
      yield* put("a.ts", "by hand\n");
      assert.match(messageOf(yield* ask(bob, "a.ts")), /unknown source/);
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("counts subagents and side chats as their thread, and forks as others", () =>
    Effect.gen(function* () {
      const { edit, ask, thread, send } = yield* sharedCheckout;
      const child = ThreadId.make("child");
      const side = ThreadId.make("side");
      const fork = ThreadId.make("fork");
      const lineage = { parentThreadId: alice, rootThreadId: alice };
      yield* thread(child, { lineage: { ...lineage, relationshipToParent: "subagent" } });
      yield* thread(side, {
        lineage: { ...lineage, relationshipToParent: "fork", sideChat: true },
      });
      yield* thread(fork, { lineage: { ...lineage, relationshipToParent: "fork" } });
      yield* send(child, { createdBy: "agent", creationSource: "mcp" });

      yield* edit(child, "a.ts");
      yield* edit(alice, "a.ts");
      yield* edit(side, "a.ts");
      yield* edit(bob, "b.ts");
      assert.include(messageOf(yield* ask(fork, "a.ts")), '"Work of alice"');
      assert.include(messageOf(yield* ask(child, "b.ts")), "report this to the agent");
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("reads the files a command writes, before and after it runs", () =>
    Effect.gen(function* () {
      const { edit, ask, askCommand, put, finished, send } = yield* sharedCheckout;
      yield* edit(alice, "a.ts");
      assert.deepEqual(yield* askCommand(bob, "cat a.ts && git status"), { type: "allow" });
      assert.strictEqual((yield* askCommand(bob, "sed -i '' s/a/b/ a.ts")).type, "refuse");
      yield* send(bob);
      assert.strictEqual((yield* askCommand(bob, "git stash -u")).type, "refuse");

      // The command names the first file; the second is known only by when it changed.
      yield* put("b.ts", "generated\n");
      yield* put("lib/generated.ts", "generated\n");
      yield* finished(alice, {
        type: "command_execution",
        input: "./generate.sh --out b.ts",
        output: "",
      });
      yield* send(bob);
      assert.include(messageOf(yield* ask(bob, "b.ts")), '"Work of alice"');
      assert.deepEqual(yield* ask(alice, "lib/generated.ts"), { type: "allow" });
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("counts a design's folder as its thread's, whoever saved the page", () =>
    Effect.gen(function* () {
      const { edits, repo, ask, edit, put, run, send } = yield* sharedCheckout;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO fork_designs ${sql.insert({
        thread_id: bob,
        folder: "design/pricing",
        steps: "[]",
        created_at: "2026-12-01T00:00:00.000Z",
      })}`;
      yield* sql`INSERT INTO fork_designs ${sql.insert({
        thread_id: bob,
        folder: "design/checkout",
        steps: "[]",
        created_at: "2026-12-02T00:00:00.000Z",
      })}`;
      yield* put("design/checkout/design.html", "second design\n");
      yield* put("design/pricing/design.html", "picked on the design page\n");
      yield* put("design/pricing-2/design.html", "of another design\n");
      yield* run("add", "-A");

      assert.deepEqual(yield* ask(bob, "design/pricing/design.html"), { type: "allow" });
      const plan = yield* edits.planCarry({ threadId: bob, checkout: repo });
      assert.deepEqual(
        plan?.files.map(({ file }) => file),
        ["design/checkout/design.html", "design/pricing/design.html"],
      );
      assert.strictEqual((yield* ask(bob, "design/pricing-2/design.html")).type, "refuse");

      yield* put("design/pricing/round-1.a.html", "by hand\n");
      yield* TestClock.adjust("5 seconds");
      yield* edit(alice, "a.ts");
      yield* send(alice);
      assert.strictEqual((yield* ask(alice, "design/pricing/round-1.a.html")).type, "refuse");
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("counts every screen of a set as the thread's that organizes it", () =>
    Effect.gen(function* () {
      const { ask, put, run } = yield* sharedCheckout;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO fork_design_boards ${sql.insert({
        thread_id: bob,
        title: "Shop",
        folder: "design/shop",
        screens: "[]",
        lead: null,
        created_at: "2026-12-01T00:00:00.000Z",
      })}`;
      yield* put("design/shop/sign-in/design.html", "picked on the design page\n");
      yield* run("add", "-A");

      assert.deepEqual(yield* ask(bob, "design/shop/sign-in/design.html"), { type: "allow" });
      assert.strictEqual((yield* ask(alice, "design/shop/sign-in/design.html")).type, "refuse");
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("only notes the overlap where the thread cannot move", () =>
    Effect.gen(function* () {
      const { edit, ask, thread, send, repo, put } = yield* sharedCheckout;
      const attached = ThreadId.make("attached");
      yield* thread(attached, { worktreePath: repo });
      yield* send(attached);
      yield* put("c.ts", "by hand\n");
      yield* edit(alice, "a.ts");
      yield* edit(attached, "c.ts");
      const noted = yield* ask(attached, "a.ts");
      assert.strictEqual(noted.type, "note");
      assert.include(messageOf(noted), '"Work of alice"');
      yield* TestClock.adjust("5 seconds");
      assert.deepEqual(yield* ask(attached, "a.ts"), { type: "allow" });
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("allows new, ignored and unversioned files beside others' edits", () =>
    Effect.gen(function* () {
      const { edit, ask, tmp, put } = yield* sharedCheckout;
      yield* edit(alice, "a.ts");
      yield* put("dist/out.js", "built\n");
      assert.deepEqual(yield* ask(bob, "new/file.ts", "dist/out.js", `${tmp}/notes.md`), {
        type: "allow",
      });
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );
});

describe("CheckoutEdits carry", () => {
  const moveBob = Effect.fnUntraced(function* (
    checkout: Effect.Success<typeof sharedCheckout>,
    beforeRelease: Effect.Effect<void, PlatformError.PlatformError> = Effect.void,
  ) {
    const { edits, repo, run, tmp } = checkout;
    const plan = yield* edits.planCarry({ threadId: bob, checkout: repo });
    if (plan === null) return assert.fail("expected edits to move");
    const worktreePath = `${tmp}/worktree`;
    yield* run("worktree", "add", "-b", "moved", worktreePath, plan.commit);
    const carried = yield* edits.copyInto(plan, worktreePath);
    yield* beforeRelease;
    yield* edits.release({ threadId: bob, plan, carried, worktreePath });
    const git = yield* GitVcsDriver.GitVcsDriver;
    const status = (cwd: string) =>
      git
        .execute({
          operation: "test",
          cwd,
          args: ["status", "--porcelain", "--untracked-files=all", "--no-renames"],
        })
        .pipe(Effect.map((result) => result.stdout.split("\n").filter(Boolean).toSorted()));
    return {
      plan,
      worktreePath,
      old: yield* status(repo),
      moved: yield* status(worktreePath),
    };
  });

  it.effect("moves only the files the thread alone changed", () =>
    Effect.gen(function* () {
      const checkout = yield* sharedCheckout;
      const { edit, edits, repo, run, put, finished } = checkout;
      const fileSystem = yield* FileSystem.FileSystem;
      yield* edit(alice, "a.ts");
      yield* put("notes.txt", "by hand\n");
      yield* edit(bob, "b.ts");
      yield* edit(bob, "lib/new file.ts");
      yield* fileSystem.chmod(`${repo}/lib/new file.ts`, 0o755);
      yield* run("add", "lib/new file.ts");
      assert.deepEqual(yield* edits.beforeWrite({ threadId: bob, cwd: repo, files: ["c.ts"] }), {
        type: "allow",
      });
      yield* fileSystem.remove(`${repo}/c.ts`);
      yield* finished(bob, { type: "file_change", fileName: `${repo}/c.ts` });
      yield* edit(alice, "d.ts");
      yield* put("d.ts", "alice and bob\n");
      yield* finished(bob, { type: "file_change", fileName: `${repo}/d.ts` });

      const { plan, worktreePath, old, moved } = yield* moveBob(checkout);

      assert.deepEqual(old, [" M a.ts", " M d.ts", "?? notes.txt"]);
      assert.deepEqual(moved, [" D c.ts", " M b.ts", '?? "lib/new file.ts"'].toSorted());
      assert.strictEqual(yield* fileSystem.readFileString(`${worktreePath}/b.ts`), "bob\n");
      const info = yield* fileSystem.stat(`${worktreePath}/lib/new file.ts`);
      assert.strictEqual(Number(info.mode) & 0o111, 0o111);
      const note = CheckoutEdits.describeCarry(plan, worktreePath);
      assert.match(note, /moved along, .*`b\.ts`, `c\.ts`, `lib\/new file\.ts`\./);
      assert.include(note, "others changed them too: `d.ts`");
      // They stay the thread's own in the new worktree.
      assert.deepEqual(
        yield* edits.beforeWrite({ threadId: bob, cwd: worktreePath, files: ["b.ts"] }),
        { type: "allow" },
      );
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("leaves a file that somebody changed again during the move", () =>
    Effect.gen(function* () {
      const checkout = yield* sharedCheckout;
      yield* checkout.edit(bob, "a.ts");
      yield* checkout.edit(bob, "b.ts");
      const { old } = yield* moveBob(checkout, checkout.put("a.ts", "changed during the move\n"));
      assert.deepEqual(old, [" M a.ts"]);
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("leaves everything while a subagent of the thread still works there", () =>
    Effect.gen(function* () {
      const { edit, edits, thread, send, repo } = yield* sharedCheckout;
      const child = ThreadId.make("child");
      yield* thread(child, {
        lineage: { parentThreadId: bob, rootThreadId: bob, relationshipToParent: "subagent" },
      });
      yield* send(child, { createdBy: "agent", creationSource: "mcp" });
      yield* edit(child, "a.ts");
      const plan = yield* edits.planCarry({ threadId: bob, checkout: repo });
      assert.deepEqual(plan?.files, []);
      assert.deepEqual(plan?.left, [{ file: "a.ts", why: "busy" }]);
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );
});

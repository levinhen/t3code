import { assert, it } from "@effect/vitest";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as TGitApi from "./TGitApi.ts";
import * as TGitSourceControlProvider from "./TGitSourceControlProvider.ts";

const mergeRequest = (overrides: Record<string, unknown> = {}) => ({
  id: 9001,
  iid: 42,
  title: "Fix paging",
  state: "opened",
  source_branch: "bugfix/paging",
  target_branch: "master",
  source_project_id: 7,
  target_project_id: 7,
  created_at: "2026-12-08T04:57:45+0000",
  ...overrides,
});

const makeProvider = (raw: ReturnType<typeof mergeRequest>, localBranches: Array<string>) =>
  Effect.gen(function* () {
    const calls: Array<string> = [];
    const api = TGitApi.TGitApi.of({
      get: (_operation, _path, schema) => Schema.decodeEffect(schema)(raw).pipe(Effect.orDie),
      getPage: () => Effect.die("unexpected getPage"),
      post: (_operation, path, schema, body) =>
        Effect.sync(() => {
          calls.push(`post ${path} ${JSON.stringify(body)}`);
        }).pipe(Effect.andThen(Schema.decodeEffect(schema)(raw)), Effect.orDie),
      currentUser: Effect.die("unexpected currentUser"),
      probeAuth: Effect.succeed({
        status: "authenticated",
        account: Option.none(),
        host: Option.none(),
        detail: Option.none(),
      }),
    });
    const provider = yield* TGitSourceControlProvider.make.pipe(
      Effect.provideService(TGitApi.TGitApi, api),
      Effect.provide(
        FileSystem.layerNoop({
          readFileString: (path) =>
            path === "/tmp/body.md" ? Effect.succeed("Body") : Effect.die(path),
        }),
      ),
      Effect.provide(
        TestSourceControlHost.layer({
          git: {
            resolvePrimaryRemoteName: () => Effect.succeed("origin"),
            readConfigValue: () => Effect.succeed("git@git.woa.com:group/project.git"),
            listLocalBranchNames: () => Effect.succeed(localBranches),
            fetchRemoteBranch: (input) =>
              Effect.sync(() => {
                calls.push(`fetch ${input.remoteName} ${input.remoteBranch}:${input.localBranch}`);
              }),
            fetchRemoteTrackingBranch: (input) =>
              Effect.sync(() => {
                calls.push(`fetch-tracking ${input.remoteName} ${input.remoteBranch}`);
              }),
            setBranchUpstream: (input) =>
              Effect.sync(() => {
                calls.push(`upstream ${input.branch} ${input.remoteName}/${input.remoteBranch}`);
              }),
            switchRef: (input) =>
              Effect.sync(() => {
                calls.push(`switch ${input.refName}`);
                return { refName: input.refName };
              }),
          },
        }),
      ),
    );
    return { calls, provider };
  });

const checkout = (raw: ReturnType<typeof mergeRequest>, localBranches: Array<string>) =>
  Effect.gen(function* () {
    const { calls, provider } = yield* makeProvider(raw, localBranches);
    const exit = yield* provider
      .checkoutChangeRequest({ cwd: "/repo", reference: "!42" })
      .pipe(Effect.exit);
    return { calls, exit };
  });

it.effect("checks out a merge request's source branch from the TGit remote", () =>
  Effect.gen(function* () {
    const { calls, exit } = yield* checkout(mergeRequest(), []);
    assert.strictEqual(exit._tag, "Success");
    assert.deepStrictEqual(calls, [
      "fetch origin bugfix/paging:bugfix/paging",
      "upstream bugfix/paging origin/bugfix/paging",
      "switch bugfix/paging",
    ]);
  }),
);

it.effect("refreshes only the tracking branch when the local branch exists", () =>
  Effect.gen(function* () {
    const { calls } = yield* checkout(mergeRequest(), ["bugfix/paging"]);
    assert.deepStrictEqual(calls, [
      "fetch-tracking origin bugfix/paging",
      "upstream bugfix/paging origin/bugfix/paging",
      "switch bugfix/paging",
    ]);
  }),
);

it.effect("refuses a merge request from a fork without touching git", () =>
  Effect.gen(function* () {
    const { calls, exit } = yield* checkout(mergeRequest({ source_project_id: 8 }), []);
    assert.strictEqual(exit._tag, "Failure");
    assert.deepStrictEqual(calls, []);
  }),
);

it.effect("opens a merge request from a branch of the checkout's repository", () =>
  Effect.gen(function* () {
    const { calls, provider } = yield* makeProvider(mergeRequest(), []);
    yield* provider.createChangeRequest({
      cwd: "/repo",
      baseRefName: "master",
      headSelector: "bugfix/paging",
      title: "Fix paging",
      bodyFile: "/tmp/body.md",
    });
    assert.deepStrictEqual(calls, [
      `post /projects/group%2Fproject/merge_requests ${JSON.stringify({
        source_branch: "bugfix/paging",
        target_branch: "master",
        title: "Fix paging",
        description: "Body",
      })}`,
    ]);
  }),
);

it.effect("refuses a merge request from another repository without calling TGit", () =>
  Effect.gen(function* () {
    const { calls, provider } = yield* makeProvider(mergeRequest(), []);
    const exit = yield* provider
      .createChangeRequest({
        cwd: "/repo",
        baseRefName: "master",
        headSelector: "someone:bugfix/paging",
        title: "Fix paging",
        bodyFile: "/tmp/body.md",
      })
      .pipe(Effect.exit);
    assert.strictEqual(exit._tag, "Failure");
    assert.deepStrictEqual(calls, []);
  }),
);

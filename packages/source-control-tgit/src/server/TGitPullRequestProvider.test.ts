import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as TGitApi from "./TGitApi.ts";
import * as TGitPullRequestProvider from "./TGitPullRequestProvider.ts";

const row = (iid: number) => ({
  id: 1000 + iid,
  iid,
  title: `MR ${iid}`,
  state: "opened",
  source_branch: `b${iid}`,
  target_branch: "master",
  created_at: "2026-12-08T04:57:45+0000",
});

it.effect("pages from the delivered offset across TGit's pages", () =>
  Effect.gen(function* () {
    const requests: Array<Readonly<Record<string, unknown>>> = [];
    const api = TGitApi.TGitApi.of({
      get: () => Effect.die("unexpected get"),
      getPage: (_operation, path, schema, params = {}) => {
        requests.push({ path, ...params });
        const page = Number(params.page);
        const rows = Array.from({ length: 50 }, (_, index) => row((page - 1) * 50 + index + 1));
        return Schema.decodeEffect(schema)(rows).pipe(
          Effect.orDie,
          Effect.map((items) => ({ items, nextPage: page + 1 })),
        );
      },
      post: () => Effect.die("unexpected post"),
      currentUser: Effect.succeed({ id: 77, username: "alice" }),
      probeAuth: Effect.succeed({
        status: "authenticated",
        account: Option.none(),
        host: Option.none(),
        detail: Option.none(),
      }),
    });
    const provider = yield* TGitPullRequestProvider.make.pipe(
      Effect.provideService(TGitApi.TGitApi, api),
    );
    const page = yield* provider.listChangeRequests({
      cwd: "/repo",
      host: "git.woa.com",
      repository: "group/project",
      state: "open",
      involvement: "authored",
      viewer: "alice",
      limit: 5,
      cursor: { updatedBefore: "2026-12-08T04:57:45.000Z", delivered: 48 },
    });
    assert.deepStrictEqual(
      page.items.map((item) => item.number),
      [49, 50, 51, 52, 53],
    );
    assert.strictEqual(page.cursorAdvance, 5);
    assert.strictEqual(page.truncated, true);
    assert.deepStrictEqual(
      requests.map((request) => [request.page, request.state, request.author_id]),
      [
        ["1", "opened", "77"],
        ["2", "opened", "77"],
      ],
    );
  }),
);

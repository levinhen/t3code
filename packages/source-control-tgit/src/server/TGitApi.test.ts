import { assert, it } from "@effect/vitest";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import * as TGitApi from "./TGitApi.ts";

it.effect("names a missing token as a missing credential without calling TGit", () =>
  Effect.gen(function* () {
    const api = yield* TGitApi.TGitApi;
    const error = yield* Effect.flip(api.get("getMergeRequest", "/projects/x", Schema.String));
    assert.strictEqual(error.reason, "missing-tool");
    assert.strictEqual((yield* api.probeAuth).status, "unauthenticated");
  }).pipe(
    Effect.provide(
      TGitApi.layer.pipe(
        Layer.provide(
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make(() => Effect.die("TGit was called without a token")),
          ),
        ),
        Layer.provide(TestSourceControlHost.layer()),
      ),
    ),
  ),
);

it.effect("posts a JSON body with the saved token and reads TGit's reply", () => {
  const requests: Array<HttpClientRequest.HttpClientRequest> = [];
  return Effect.gen(function* () {
    const settings = yield* TestSourceControlHost.TestSourceControlHostSettings;
    yield* settings.update({ sourceControlHosts: { tgit: { token: "saved-token" } } });
    const api = yield* TGitApi.TGitApi;
    const reply = yield* api.post(
      "createMergeRequest",
      "/projects/group%2Fproject/merge_requests",
      Schema.Struct({ iid: Schema.Number }),
      { source_branch: "fix", target_branch: "master", title: "Fix" },
    );
    assert.strictEqual(reply.iid, 5);
    const [request] = requests;
    assert.strictEqual(request?.method, "POST");
    assert.strictEqual(
      request?.url,
      "https://git.woa.com/api/v3/projects/group%2Fproject/merge_requests",
    );
    assert.strictEqual(request?.headers["private-token"], "saved-token");
    const body = (request?.body as { readonly body?: Uint8Array } | undefined)?.body;
    assert.deepStrictEqual(JSON.parse(new TextDecoder().decode(body)), {
      source_branch: "fix",
      target_branch: "master",
      title: "Fix",
    });
  }).pipe(
    Effect.provide(
      TGitApi.layer.pipe(
        Layer.provide(
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make((request) =>
              Effect.sync(() => {
                requests.push(request);
                return HttpClientResponse.fromWeb(
                  request,
                  Response.json({ iid: 5 }, { status: 201 }),
                );
              }),
            ),
          ),
        ),
        Layer.provideMerge(TestSourceControlHost.layer()),
      ),
    ),
  );
});

it.effect("quotes a validation failure TGit lists under its fields", () =>
  Effect.gen(function* () {
    const settings = yield* TestSourceControlHost.TestSourceControlHostSettings;
    yield* settings.update({ sourceControlHosts: { tgit: { token: "saved-token" } } });
    const api = yield* TGitApi.TGitApi;
    const error = yield* Effect.flip(
      api.post("createMergeRequest", "/projects/x/merge_requests", Schema.Unknown, {}),
    );
    assert.strictEqual(error.reason, "failed");
    assert.strictEqual(error.detail, "Must bind a TAPD ticket; Title is too long");
  }).pipe(
    Effect.provide(
      TGitApi.layer.pipe(
        Layer.provide(
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make((request) =>
              Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  Response.json(
                    {
                      message: { base: ["Must bind a TAPD ticket"], title: ["Title is too long"] },
                    },
                    { status: 422 },
                  ),
                ),
              ),
            ),
          ),
        ),
        Layer.provideMerge(TestSourceControlHost.layer()),
      ),
    ),
  ),
);

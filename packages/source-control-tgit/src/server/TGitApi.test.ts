import { assert, it } from "@effect/vitest";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { HttpClient } from "effect/http";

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

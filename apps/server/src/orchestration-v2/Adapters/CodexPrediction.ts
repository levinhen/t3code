import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as CodexClient from "effect-codex-app-server/client";

// The experimental prediction methods are newer than the generated client.
const decodeUpdate = Schema.decodeUnknownOption(
  Schema.Struct({
    threadId: Schema.String,
    sourceTurnId: Schema.String,
    result: Schema.Union([
      Schema.Struct({ type: Schema.Literal("completed"), text: Schema.NullOr(Schema.String) }),
      Schema.Struct({ type: Schema.Literal("failed") }),
    ]),
  }),
);

export const makeCodexPrediction = Effect.fn("CodexPrediction.make")(function* (
  client: CodexClient.CodexAppServerClient["Service"],
) {
  const pending = new Map<
    string,
    {
      sourceTurnId: string;
      reply: Deferred.Deferred<string | null>;
    }
  >();
  let supported = true;

  yield* client.handleUnknownServerNotification((method, params) => {
    if (method !== "thread/prediction/updated") return Effect.void;
    const update = decodeUpdate(params);
    if (Option.isNone(update)) return Effect.void;
    const { threadId, sourceTurnId, result } = update.value;
    const current = pending.get(threadId);
    if (current?.sourceTurnId !== sourceTurnId) return Effect.void;
    return Deferred.succeed(current.reply, result.type === "completed" ? result.text : null).pipe(
      Effect.asVoid,
    );
  });

  const cancel = Effect.fnUntraced(function* (threadId: string) {
    const current = pending.get(threadId);
    if (current !== undefined) {
      pending.delete(threadId);
      yield* Deferred.succeed(current.reply, null);
    }
  });

  // Only an unsupported method warrants a second request. A native result can be empty.
  const request = Effect.fn("CodexPrediction.request")(function* (
    threadId: string,
    sourceTurnId: string,
  ) {
    if (!supported) return undefined;
    yield* cancel(threadId);
    const reply = yield* Deferred.make<string | null>();
    pending.set(threadId, { sourceTurnId, reply });
    return yield* client.raw.request("thread/prediction/request", { threadId, sourceTurnId }).pipe(
      Effect.andThen(Deferred.await(reply)),
      Effect.timeout("2 minutes"),
      Effect.catchTags({
        CodexAppServerRequestError: (error) => {
          if (
            error.code === -32601 ||
            (error.code === -32600 &&
              error.errorMessage.startsWith("Invalid request: unknown variant"))
          ) {
            supported = false;
            return Effect.undefined;
          }
          return Effect.fail(error);
        },
      }),
      Effect.ensuring(
        Effect.sync(() => {
          if (pending.get(threadId)?.reply === reply) pending.delete(threadId);
        }),
      ),
    );
  });

  return { request, cancel };
});

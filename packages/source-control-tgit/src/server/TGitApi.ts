import { requireSettingsSecretLiteral } from "@t3tools/contracts/settingsSecretValue";
import type { SourceControlProviderAuth } from "@t3tools/contracts/sourceControl";
import * as SourceControlHost from "@t3tools/source-control-core/server/SourceControlHost";
import { readSourceControlHostSettings } from "@t3tools/source-control-core/shared/definition";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import { definition, settings, TGIT_HOST } from "../shared/definition.ts";
import { RawCurrentUser } from "./tgitJson.ts";

const API_ROOT = `https://${TGIT_HOST}/api/v3`;
const TIMEOUT = Duration.seconds(30);
const CONCURRENCY = 4;
const NO_REDIRECT: RequestInit = { redirect: "manual" };
const HEADER_SAFE = /^[\x21-\x7e]+$/u;

const TGitApiFailure = Schema.Literals([
  // No token saved, named the way pull request readers name a missing credential.
  "missing-tool",
  "unauthenticated",
  "forbidden",
  "rate-limited",
  "not-found",
  "failed",
]);

export class TGitApiError extends Schema.TaggedError<TGitApiError>()("TGitApiError", {
  operation: Schema.String,
  status: Schema.NullOr(Schema.Int),
  reason: TGitApiFailure,
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `TGit ${this.operation} failed: ${this.detail}`;
  }
}

export interface TGitPage<A> {
  readonly items: A;
  readonly nextPage: number | null;
}

export type TGitParams = Readonly<Record<string, string | ReadonlyArray<string>>>;

/** TGit takes a project's full path in place of its id, with `/` escaped. */
export const projectPath = (repository: string) => `/projects/${encodeURIComponent(repository)}`;

export class TGitApi extends Context.Service<
  TGitApi,
  {
    readonly get: <S extends Schema.Top>(
      operation: string,
      path: string,
      schema: S,
      params?: TGitParams,
    ) => Effect.Effect<S["Type"], TGitApiError, S["DecodingServices"]>;
    readonly getPage: <S extends Schema.Top>(
      operation: string,
      path: string,
      schema: S,
      params?: TGitParams,
    ) => Effect.Effect<TGitPage<S["Type"]>, TGitApiError, S["DecodingServices"]>;
    readonly post: <S extends Schema.Top>(
      operation: string,
      path: string,
      schema: S,
      body: Readonly<Record<string, unknown>>,
    ) => Effect.Effect<S["Type"], TGitApiError, S["DecodingServices"]>;
    /** The account the configured token belongs to. */
    readonly currentUser: Effect.Effect<typeof RawCurrentUser.Type, TGitApiError>;
    readonly probeAuth: Effect.Effect<SourceControlProviderAuth>;
  }
>()("@t3tools/source-control-tgit/server/TGitApi") {}

const reasonForStatus = (status: number): typeof TGitApiFailure.Type =>
  status === 401
    ? "unauthenticated"
    : status === 403
      ? "forbidden"
      : status === 404
        ? "not-found"
        : // TGit answers 423 when an account goes over its request rate.
          status === 429 || status === 423
          ? "rate-limited"
          : "failed";

const decodeMessage = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ message: Schema.optional(Schema.Unknown) })),
);

// Validation failures name their fields in a list or an object of lists.
const messageLines = (value: unknown): ReadonlyArray<string> =>
  typeof value === "string"
    ? [value]
    : Array.isArray(value)
      ? value.flatMap(messageLines)
      : typeof value === "object" && value !== null
        ? Object.values(value).flatMap(messageLines)
        : [];

function problemText(text: string): string | undefined {
  const message = Option.getOrUndefined(decodeMessage(text))?.message;
  const line = messageLines(message).join("; ").replace(/\s+/gu, " ").trim();
  if (line.length === 0) return undefined;
  return line.length > 300 ? `${line.slice(0, 300)}…` : line;
}

const MISSING_TOKEN = `No TGit private token is configured. Add one in Settings → Source control & issues.`;

/** @public */
export const make = Effect.gen(function* () {
  const httpClient = yield* HttpClient.HttpClient;
  const host = yield* SourceControlHost.SourceControlHost;
  const slots = yield* Semaphore.make(CONCURRENCY);
  const viewer = yield* Ref.make<{
    readonly token: string;
    readonly user: typeof RawCurrentUser.Type;
  } | null>(null);

  const token = Effect.fn("TGitApi.token")(function* (operation: string) {
    const saved = yield* host.settings.getWithSecrets(definition.kind).pipe(
      Effect.map((current) => ({
        tgit: readSourceControlHostSettings(settings, current.sourceControlHosts[definition.kind]),
        secretProviders: current.secretProviders,
      })),
      // No cause: a settings decode error can quote a hand-edited token.
      Effect.orElseSucceed(() => ({
        tgit: readSourceControlHostSettings(settings, {}),
        secretProviders: {},
      })),
    );
    const value = yield* requireSettingsSecretLiteral(saved.tgit.token, saved.secretProviders).pipe(
      Effect.mapError(
        (error) =>
          new TGitApiError({
            operation,
            status: null,
            reason: "unauthenticated",
            detail: error.message,
          }),
      ),
    );
    const trimmed = value.trim();
    if (trimmed === "") {
      return yield* new TGitApiError({
        operation,
        status: null,
        reason: "missing-tool",
        detail: MISSING_TOKEN,
      });
    }
    if (!HEADER_SAFE.test(trimmed)) {
      return yield* new TGitApiError({
        operation,
        status: null,
        reason: "unauthenticated",
        detail: "The saved TGit private token has characters a token cannot contain.",
      });
    }
    return trimmed;
  });

  const send = Effect.fn("TGitApi.send")(function* <S extends Schema.Top>(
    operation: string,
    path: string,
    schema: S,
    options: {
      readonly params?: TGitParams | undefined;
      readonly body?: Readonly<Record<string, unknown>>;
      readonly credential?: string;
    },
  ) {
    const fail = (status: number | null, detail: string, cause?: unknown) =>
      new TGitApiError({
        operation,
        status,
        reason: status === null ? "failed" : reasonForStatus(status),
        detail,
        ...(cause === undefined ? {} : { cause }),
      });
    const privateToken = options.credential ?? (yield* token(operation));
    yield* Effect.annotateCurrentSpan({ "tgit.operation": operation });
    const url = `${API_ROOT}${path}`;
    const request = (
      options.body === undefined
        ? HttpClientRequest.get(
            url,
            options.params === undefined ? {} : { urlParams: options.params },
          )
        : HttpClientRequest.post(url).pipe(HttpClientRequest.bodyJsonUnsafe(options.body))
    ).pipe(
      HttpClientRequest.setHeaders({
        accept: "application/json",
        "private-token": privateToken,
        "user-agent": "t3code",
      }),
    );
    const response = yield* slots.withPermits(1)(
      Effect.gen(function* () {
        const response = yield* httpClient.execute(request).pipe(
          // Client spans expose query strings naming branches and searches.
          Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
          // fetch would carry the private token to wherever a redirect points.
          Effect.provideService(FetchHttpClient.RequestInit, NO_REDIRECT),
        );
        return {
          status: response.status,
          nextPage: response.headers["x-next-page"],
          text: yield* response.text,
        };
      }).pipe(
        Effect.timeout(TIMEOUT),
        Effect.mapError((cause) => fail(null, `Could not reach ${TGIT_HOST}.`, cause)),
      ),
    );
    yield* Effect.annotateCurrentSpan({ "http.response.status_code": response.status });
    if (response.status < 200 || response.status >= 300) {
      return yield* fail(
        response.status,
        problemText(response.text) ?? `TGit answered HTTP ${response.status}.`,
      );
    }
    const items = yield* Schema.decodeEffect(Schema.fromJsonString(schema))(response.text).pipe(
      Effect.mapError((cause) => fail(null, `TGit sent an unexpected ${operation} reply.`, cause)),
    );
    const next = Number.parseInt(response.nextPage ?? "", 10);
    return { items, nextPage: Number.isSafeInteger(next) && next > 0 ? next : null };
  });

  const get = <S extends Schema.Top>(
    operation: string,
    path: string,
    schema: S,
    params?: TGitParams,
  ) => send(operation, path, schema, { params }).pipe(Effect.map((page) => page.items));

  const getPage = <S extends Schema.Top>(
    operation: string,
    path: string,
    schema: S,
    params?: TGitParams,
  ) => send(operation, path, schema, { params });

  const post = <S extends Schema.Top>(
    operation: string,
    path: string,
    schema: S,
    body: Readonly<Record<string, unknown>>,
  ) => send(operation, path, schema, { body }).pipe(Effect.map((page) => page.items));

  // Keyed by the token, so a token swapped in Settings names its own account.
  const currentUser = Effect.gen(function* () {
    const current = yield* token("currentUser");
    const known = yield* Ref.get(viewer);
    if (known?.token === current) return known.user;
    const user = yield* send("currentUser", "/user", RawCurrentUser, { credential: current }).pipe(
      Effect.map((page) => page.items),
    );
    yield* Ref.set(viewer, { token: current, user });
    return user;
  });

  const probeAuth: Effect.Effect<SourceControlProviderAuth> = currentUser.pipe(
    Effect.map((user): SourceControlProviderAuth => ({
      status: "authenticated",
      account: Option.some(user.username),
      host: Option.some(TGIT_HOST),
      detail: Option.none(),
    })),
    Effect.catch((error) =>
      Effect.succeed<SourceControlProviderAuth>({
        status:
          error.reason === "unauthenticated" || error.reason === "missing-tool"
            ? "unauthenticated"
            : "unknown",
        account: Option.none(),
        host: Option.some(TGIT_HOST),
        detail: Option.some(error.detail),
      }),
    ),
  );

  return TGitApi.of({ get, getPage, post, currentUser, probeAuth });
});

export const layer = Layer.effect(TGitApi, make);

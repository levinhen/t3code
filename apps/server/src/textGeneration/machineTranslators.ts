import * as NodeCrypto from "node:crypto";

import { MACHINE_TRANSLATOR_NAMES, type MachineTranslatorKind } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  type HttpClientResponse,
} from "effect/http";

import type { MarkupMode } from "./machineTranslationMarkdown.ts";

/** A machine translation account, its key already read from wherever settings keep it. */
export interface MachineTranslatorAccount {
  readonly apiKey: string;
  readonly keyId: string | undefined;
  readonly region: string | undefined;
  /** Names the account in errors. */
  readonly label: string;
}

/** Why a translation request failed, worded for the person who configured the service. */
export class MachineTranslatorRequestError extends Schema.TaggedError<MachineTranslatorRequestError>()(
  "MachineTranslatorRequestError",
  { detail: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {}

export interface MachineTranslatorDriver {
  readonly name: string;
  readonly markup: MarkupMode;
  /** Per request; services cap how many texts and characters one request carries. */
  readonly maxTexts: number;
  readonly maxCharacters: number;
  readonly translate: (
    account: MachineTranslatorAccount,
    texts: ReadonlyArray<string>,
    targetLocale: string,
  ) => Effect.Effect<ReadonlyArray<string>, MachineTranslatorRequestError, HttpClient.HttpClient>;
}

const REQUEST_TIMEOUT = "30 seconds";
const MAX_ERROR_DETAIL_LENGTH = 300;

interface Locale {
  readonly language: string;
  readonly region: string | undefined;
  readonly traditional: boolean;
}

const parseLocale = (tag: string): Locale => {
  const [language = "", ...subtags] = tag.split(/[-_]/);
  const region = subtags.find((subtag) => /^[A-Za-z]{2}$|^\d{3}$/.test(subtag))?.toUpperCase();
  return {
    language: language.toLowerCase(),
    region,
    traditional:
      subtags.some((subtag) => subtag.toLowerCase() === "hant") ||
      region === "TW" ||
      region === "HK" ||
      region === "MO",
  };
};

const describeStatus = (label: string, status: number, message: string | undefined) => {
  const reason =
    status === 401 || status === 403
      ? "rejected the key"
      : status === 429
        ? "is rate-limiting requests"
        : status === 456
          ? "has used up its quota"
          : `returned HTTP ${status}`;
  const detail = message?.trim().slice(0, MAX_ERROR_DETAIL_LENGTH);
  return `${label} ${reason}${detail ? `: ${detail}` : "."}`;
};

const ErrorMessage = Schema.Union([
  Schema.Struct({ error: Schema.Struct({ message: Schema.String }) }),
  Schema.Struct({ message: Schema.String }),
]);
const decodeErrorMessage = Schema.decodeUnknownOption(ErrorMessage);

/** Sends a request and decodes a 2xx JSON body; anything else becomes a readable error. */
const sendJson = Effect.fn("MachineTranslator.sendJson")(function* <S extends Schema.Top>(
  label: string,
  request: HttpClientRequest.HttpClientRequest,
  schema: S,
) {
  const http = yield* HttpClient.HttpClient;
  const response: HttpClientResponse.HttpClientResponse = yield* http.execute(request).pipe(
    // A redirect could carry the key to another origin.
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    Effect.provideService(HttpClient.TracerPropagationEnabled, false),
    Effect.mapError(
      (cause) =>
        new MachineTranslatorRequestError({
          detail: `Couldn't reach ${label}. Check your connection.`,
          cause,
        }),
    ),
  );
  const body = yield* response.json.pipe(Effect.orElseSucceed((): unknown => undefined));
  if (response.status < 200 || response.status >= 300) {
    const decoded = decodeErrorMessage(body);
    const message =
      decoded._tag === "Some"
        ? "error" in decoded.value
          ? decoded.value.error.message
          : decoded.value.message
        : undefined;
    return yield* new MachineTranslatorRequestError({
      detail: describeStatus(label, response.status, message),
    });
  }
  return yield* Schema.decodeUnknownEffect(schema)(body).pipe(
    Effect.mapError(
      (cause) =>
        new MachineTranslatorRequestError({
          detail: `${label} returned a reply T3 Code couldn't read.`,
          cause,
        }),
    ),
  );
});

const withTimeout =
  (label: string) =>
  <A, R>(effect: Effect.Effect<A, MachineTranslatorRequestError, R>) =>
    effect.pipe(
      Effect.timeoutOrElse({
        duration: REQUEST_TIMEOUT,
        orElse: () =>
          Effect.fail(
            new MachineTranslatorRequestError({ detail: `${label} took too long to respond.` }),
          ),
      }),
    );

const sameCount = (label: string, expected: number) => (translated: ReadonlyArray<string>) =>
  translated.length === expected
    ? Effect.succeed(translated)
    : Effect.fail(
        new MachineTranslatorRequestError({
          detail: `${label} returned ${translated.length} translations for ${expected} texts.`,
        }),
      );

const GoogleReply = Schema.Struct({
  data: Schema.Struct({
    translations: Schema.Array(Schema.Struct({ translatedText: Schema.String })),
  }),
});

const google: MachineTranslatorDriver = {
  name: MACHINE_TRANSLATOR_NAMES.google,
  markup: "html",
  maxTexts: 128,
  maxCharacters: 5_000,
  translate: (account, texts, targetLocale) => {
    const locale = parseLocale(targetLocale);
    const target =
      locale.language === "zh"
        ? locale.traditional
          ? "zh-TW"
          : "zh-CN"
        : locale.language === "pt" && locale.region === "PT"
          ? "pt-PT"
          : locale.language;
    const request = HttpClientRequest.post(
      "https://translation.googleapis.com/language/translate/v2",
    ).pipe(
      HttpClientRequest.setHeader("x-goog-api-key", account.apiKey),
      HttpClientRequest.bodyJsonUnsafe({ q: texts, target, format: "html" }),
    );
    return sendJson(account.label, request, GoogleReply).pipe(
      Effect.map((reply) => reply.data.translations.map((entry) => entry.translatedText)),
      Effect.flatMap(sameCount(account.label, texts.length)),
      withTimeout(account.label),
    );
  },
};

const AzureReply = Schema.Array(
  Schema.Struct({ translations: Schema.Array(Schema.Struct({ text: Schema.String })) }),
);

const azure: MachineTranslatorDriver = {
  name: MACHINE_TRANSLATOR_NAMES.azure,
  markup: "html",
  maxTexts: 100,
  maxCharacters: 10_000,
  translate: (account, texts, targetLocale) => {
    const locale = parseLocale(targetLocale);
    const target =
      locale.language === "zh"
        ? locale.traditional
          ? "zh-Hant"
          : "zh-Hans"
        : locale.language === "pt" && locale.region === "PT"
          ? "pt-pt"
          : locale.language;
    let request = HttpClientRequest.post(
      "https://api.cognitive.microsofttranslator.com/translate",
    ).pipe(
      HttpClientRequest.setUrlParams({ "api-version": "3.0", to: target, textType: "html" }),
      HttpClientRequest.setHeader("Ocp-Apim-Subscription-Key", account.apiKey),
      HttpClientRequest.bodyJsonUnsafe(texts.map((text) => ({ Text: text }))),
    );
    // Regional and multi-service resources need their region; global ones must not send it.
    if (account.region) {
      request = HttpClientRequest.setHeader(
        request,
        "Ocp-Apim-Subscription-Region",
        account.region,
      );
    }
    return sendJson(account.label, request, AzureReply).pipe(
      Effect.map((reply) => reply.map((entry) => entry.translations[0]?.text ?? "")),
      Effect.flatMap(sameCount(account.label, texts.length)),
      withTimeout(account.label),
    );
  },
};

const DeepLReply = Schema.Struct({
  translations: Schema.Array(Schema.Struct({ text: Schema.String })),
});

const deepl: MachineTranslatorDriver = {
  name: MACHINE_TRANSLATOR_NAMES.deepl,
  markup: "html",
  maxTexts: 50,
  maxCharacters: 30_000,
  translate: (account, texts, targetLocale) => {
    const locale = parseLocale(targetLocale);
    const target =
      locale.language === "zh"
        ? locale.traditional
          ? "ZH-HANT"
          : "ZH-HANS"
        : locale.language === "en"
          ? locale.region === "GB"
            ? "EN-GB"
            : "EN-US"
          : locale.language === "pt"
            ? locale.region === "PT"
              ? "PT-PT"
              : "PT-BR"
            : locale.language.toUpperCase();
    // DeepL API Free keys end in ":fx" and only work on the free endpoint.
    const host = account.apiKey.endsWith(":fx") ? "api-free.deepl.com" : "api.deepl.com";
    const request = HttpClientRequest.post(`https://${host}/v2/translate`).pipe(
      HttpClientRequest.setHeader("Authorization", `DeepL-Auth-Key ${account.apiKey}`),
      HttpClientRequest.bodyJsonUnsafe({ text: texts, target_lang: target, tag_handling: "html" }),
    );
    return sendJson(account.label, request, DeepLReply).pipe(
      Effect.map((reply) => reply.translations.map((entry) => entry.text)),
      Effect.flatMap(sameCount(account.label, texts.length)),
      withTimeout(account.label),
    );
  },
};

const TencentReply = Schema.Struct({
  Response: Schema.Struct({
    TargetTextList: Schema.optional(Schema.Array(Schema.String)),
    Error: Schema.optional(Schema.Struct({ Code: Schema.String, Message: Schema.String })),
  }),
});

const TENCENT_HOST = "tmt.tencentcloudapi.com";
const TENCENT_ACTION = "TextTranslateBatch";
const TENCENT_CONTENT_TYPE = "application/json; charset=utf-8";

const sha256 = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");
const hmac = (key: string | Buffer, value: string) =>
  NodeCrypto.createHmac("sha256", key).update(value).digest();

/** Tencent Cloud API 3.0 signature (TC3-HMAC-SHA256) headers for one request body. */
export function tencentCloudHeaders(input: {
  readonly secretId: string;
  readonly secretKey: string;
  readonly region: string;
  readonly body: string;
  readonly timestamp: number;
}): Record<string, string> {
  const date = new Date(input.timestamp * 1000).toISOString().slice(0, 10);
  const service = "tmt";
  const signedHeaders = "content-type;host;x-tc-action";
  const canonicalRequest = [
    "POST",
    "/",
    "",
    `content-type:${TENCENT_CONTENT_TYPE}\nhost:${TENCENT_HOST}\nx-tc-action:${TENCENT_ACTION.toLowerCase()}\n`,
    signedHeaders,
    sha256(input.body),
  ].join("\n");
  const scope = `${date}/${service}/tc3_request`;
  const stringToSign = [
    "TC3-HMAC-SHA256",
    String(input.timestamp),
    scope,
    sha256(canonicalRequest),
  ].join("\n");
  const signingKey = hmac(hmac(hmac(`TC3${input.secretKey}`, date), service), "tc3_request");
  const signature = NodeCrypto.createHmac("sha256", signingKey).update(stringToSign).digest("hex");
  return {
    Authorization: `TC3-HMAC-SHA256 Credential=${input.secretId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    "X-TC-Action": TENCENT_ACTION,
    "X-TC-Timestamp": String(input.timestamp),
    "X-TC-Version": "2018-03-21",
    "X-TC-Region": input.region,
  };
}

const translateWithTencent = Effect.fn("MachineTranslator.tencent")(function* (
  account: MachineTranslatorAccount,
  texts: ReadonlyArray<string>,
  targetLocale: string,
) {
  if (!account.keyId) {
    return yield* new MachineTranslatorRequestError({
      detail: `${account.label} needs a SecretId.`,
    });
  }
  const locale = parseLocale(targetLocale);
  const target = locale.language === "zh" ? (locale.traditional ? "zh-TW" : "zh") : locale.language;
  const body = JSON.stringify({
    Source: "auto",
    Target: target,
    ProjectId: 0,
    SourceTextList: texts,
  });
  const request = HttpClientRequest.post(`https://${TENCENT_HOST}/`).pipe(
    HttpClientRequest.setHeaders(
      tencentCloudHeaders({
        secretId: account.keyId,
        secretKey: account.apiKey,
        region: account.region ?? "ap-guangzhou",
        body,
        timestamp: Math.floor(Date.now() / 1000),
      }),
    ),
    HttpClientRequest.bodyText(body, TENCENT_CONTENT_TYPE),
  );
  const reply = yield* sendJson(account.label, request, TencentReply);
  // Tencent Cloud answers errors with HTTP 200 and an Error object.
  const error = reply.Response.Error;
  if (error) {
    const reason = error.Code.startsWith("AuthFailure")
      ? "rejected the key"
      : error.Code.includes("LimitExceeded") || error.Code.includes("NoFreeAmount")
        ? "has used up its quota or rate limit"
        : "couldn't translate";
    return yield* new MachineTranslatorRequestError({
      detail: `${account.label} ${reason}: ${error.Code}: ${error.Message.slice(0, MAX_ERROR_DETAIL_LENGTH)}`,
    });
  }
  return yield* sameCount(account.label, texts.length)(reply.Response.TargetTextList ?? []);
});

const tencent: MachineTranslatorDriver = {
  name: MACHINE_TRANSLATOR_NAMES.tencent,
  markup: "plain",
  maxTexts: 50,
  maxCharacters: 5_000,
  translate: (account, texts, targetLocale) =>
    translateWithTencent(account, texts, targetLocale).pipe(withTimeout(account.label)),
};

export const MACHINE_TRANSLATOR_DRIVERS: Readonly<
  Record<MachineTranslatorKind, MachineTranslatorDriver>
> = { google, azure, deepl, tencent };

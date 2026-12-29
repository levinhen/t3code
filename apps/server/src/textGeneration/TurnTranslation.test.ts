import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettings as ServerSettingsShape } from "@t3tools/contracts/settings";
import type { MachineTranslatorConfig, TurnTranslationInput } from "@t3tools/contracts/turnTranslation";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import { makeUsageLedger } from "./machineTranslationUsage.ts";
import * as TextGeneration from "./TextGeneration.ts";
import * as TurnTranslation from "./TurnTranslation.ts";

const textGenerationSelection = {
  instanceId: ProviderInstanceId.make("fakeapi"),
  model: "fake-model",
};

type ModelCall = { prompt: string; modelSelection: ModelSelection };
type HttpCall = { url: string; headers: Readonly<Record<string, string>>; body: unknown };

const AZURE: MachineTranslatorConfig = {
  id: "azure",
  kind: "azure",
  apiKey: "azure-key",
  enabled: true,
};
const GOOGLE: MachineTranslatorConfig = {
  id: "google",
  kind: "google",
  apiKey: "google-key",
  enabled: true,
};

/** Drops the protected tags from a line saying "tags", and every placeholder from one saying "lost". */
const garble = (text: string) =>
  /lost/i.test(text)
    ? text.replaceAll(/\{\{\d+\}\}/g, "")
    : text.includes("tags")
      ? text.replaceAll(/<span[^>]*>.*?<\/span>/g, "")
      : text;

/** Azure is out of quota; Google prefixes each text with "译 ". */
const respond = (url: string, body: unknown): Response => {
  if (url.includes("microsofttranslator.com")) {
    return Response.json(
      { error: { code: 403001, message: "Free quota exceeded." } },
      { status: 403 },
    );
  }
  const { q } = body as { q: ReadonlyArray<string> };
  return Response.json({
    data: { translations: q.map((text) => ({ translatedText: `译 ${garble(text)}` })) },
  });
};

const withTranslation = <A, E>(
  calls: { model: Ref.Ref<ReadonlyArray<ModelCall>>; http: Ref.Ref<ReadonlyArray<HttpCall>> },
  settings: Partial<ServerSettingsShape>,
  effect: Effect.Effect<
    A,
    E,
    TurnTranslation.TurnTranslation | ServerConfig.ServerConfig | FileSystem.FileSystem | Path.Path
  >,
) =>
  effect.pipe(
    Effect.provide(
      Layer.effect(TurnTranslation.TurnTranslation, TurnTranslation.make).pipe(
        Layer.provide(
          Layer.succeed(TextGeneration.TextGeneration, {
            generateTranscriptionPostProcessing: (input: ModelCall) =>
              Ref.update(calls.model, (all) => [...all, input]).pipe(
                // The router fell back to another model.
                Effect.as({
                  transcription: "\n我来看看。\n<next-message/>\n完成了。\n",
                  modelSelection: {
                    instanceId: ProviderInstanceId.make("claudeAgent"),
                    model: "claude-haiku-4-5",
                  },
                }),
              ),
          } as unknown as TextGeneration.TextGeneration["Service"]),
        ),
        Layer.provide(
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make((request) =>
              Effect.gen(function* () {
                const body =
                  request.body._tag === "Uint8Array"
                    ? JSON.parse(new TextDecoder().decode(request.body.body))
                    : undefined;
                yield* Ref.update(calls.http, (all) => [
                  ...all,
                  { url: request.url, headers: request.headers, body },
                ]);
                return HttpClientResponse.fromWeb(request, respond(request.url, body));
              }),
            ),
          ),
        ),
        Layer.provide(
          Layer.succeed(SecretResolver.SecretResolver, {
            label: (provider) => Effect.succeed(provider),
            read: (references) => Effect.succeed(references.map(() => undefined)),
            invalidate: () => Effect.void,
          }),
        ),
        Layer.provide(
          ServerSettings.layerTest({
            textGenerators: {
              [textGenerationSelection.instanceId]: {
                kind: "openaiCompatible",
                baseUrl: "http://127.0.0.1:18999/v1",
                enabled: true,
              },
            },
            textGenerationModelSelection: textGenerationSelection,
            ...settings,
          }),
        ),
        Layer.provideMerge(
          ServerConfig.layerTest(process.cwd(), { prefix: "t3-turn-translation-" }),
        ),
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  );

const makeCalls = Effect.gen(function* () {
  return {
    model: yield* Ref.make<ReadonlyArray<ModelCall>>([]),
    http: yield* Ref.make<ReadonlyArray<HttpCall>>([]),
  };
});

const translate = (input: TurnTranslationInput) =>
  Effect.flatMap(TurnTranslation.TurnTranslation, (translation) => translation.translate(input));

it.effect("translates a turn's messages in order with the text generation model", () =>
  Effect.gen(function* () {
    const calls = yield* makeCalls;
    const result = yield* withTranslation(
      calls,
      {},
      translate({ texts: ["  Let me look.  ", "   ", "Done."], targetLocale: "zh" }),
    );
    assert.deepStrictEqual(result, {
      text: "我来看看。\n\n---\n\n完成了。",
      texts: ["我来看看。", "完成了。"],
      translator: "Claude Haiku 4.5",
    });
    const [call] = yield* Ref.get(calls.model);
    assert.deepStrictEqual(
      { instanceId: call?.modelSelection.instanceId, model: call?.modelSelection.model },
      textGenerationSelection,
    );
    assert.include(call?.prompt, "into Simplified Chinese");
    assert.include(
      call?.prompt,
      '<message index="1">\nLet me look.\n</message>\n\n<message index="2">\nDone.\n</message>',
    );
  }),
);

it.effect("keeps no translation whose messages the model merged, so asking again tries again", () =>
  Effect.gen(function* () {
    const calls = yield* makeCalls;
    const texts = ["Pick a database", "Which one?", "SQLite"];
    const [first, again] = yield* withTranslation(
      calls,
      {},
      Effect.all([
        translate({ texts, targetLocale: "zh" }),
        translate({ texts, targetLocale: "zh" }),
      ]),
    );
    assert.deepStrictEqual(first, {
      text: "我来看看。\n\n---\n\n完成了。",
      translator: "Claude Haiku 4.5",
    });
    assert.deepStrictEqual(again, first);
    assert.lengthOf(yield* Ref.get(calls.model), 2);
  }),
);

it.effect("refuses a turn too long to translate without calling a model", () =>
  Effect.gen(function* () {
    const calls = yield* makeCalls;
    const error = yield* withTranslation(
      calls,
      {},
      translate({ texts: ["a".repeat(40_000), "b".repeat(40_000)], targetLocale: "zh" }).pipe(
        Effect.flip,
      ),
    );
    assert.strictEqual(error.detail, "This turn is too long to translate at once.");
    assert.lengthOf(yield* Ref.get(calls.model), 0);
  }),
);

it.effect("falls through the machine translators in order and keeps code as written", () =>
  Effect.gen(function* () {
    const calls = yield* makeCalls;
    const [result, usage] = yield* withTranslation(
      calls,
      {
        translationEngine: "machine",
        machineTranslators: [
          { ...GOOGLE, id: "off", enabled: false },
          { ...AZURE, id: "azure-full", apiKey: "azure-full-key" },
          AZURE,
          GOOGLE,
        ],
      },
      Effect.gen(function* () {
        const { stateDir } = yield* ServerConfig.ServerConfig;
        const ledger = yield* makeUsageLedger(`${stateDir}/machine-translation-usage.json`);
        yield* ledger.reserve(
          "azure",
          { apiKey: "azure-full-key", region: undefined, label: "Azure" },
          1_799_990,
        );
        const translation = yield* TurnTranslation.TurnTranslation;
        return yield* Effect.all([
          translation.translate({ texts: ["Let me look at `a.ts`.", "Done."], targetLocale: "zh" }),
          translation.usage,
        ]);
      }),
    );
    assert.deepStrictEqual(result, {
      text: "译 Let me look at `a.ts`.\n\n---\n\n译 Done.",
      texts: ["译 Let me look at `a.ts`.", "译 Done."],
      translator: "Google Translate",
    });
    // The Azure account that would pass its allowance sent nothing; the other was refused but still counts.
    const [azure, google, ...rest] = yield* Ref.get(calls.http);
    assert.lengthOf(rest, 0);
    assert.strictEqual(azure?.url, "https://api.cognitive.microsofttranslator.com/translate");
    assert.strictEqual(azure?.headers["ocp-apim-subscription-key"], "azure-key");
    assert.strictEqual(google?.url, "https://translation.googleapis.com/language/translate/v2");
    assert.strictEqual(google?.headers["x-goog-api-key"], "google-key");
    const sent = ['Let me look at <span translate="no" class="notranslate">{{0}}</span>.', "Done."];
    assert.deepStrictEqual(google?.body, { q: sent, target: "zh-CN", format: "html" });
    assert.lengthOf(yield* Ref.get(calls.model), 0);
    const characters = sent.join("").length;
    assert.deepStrictEqual(usage, [
      { id: "off", used: characters, limit: 450_000 },
      { id: "azure-full", used: 1_799_990, limit: 1_800_000 },
      { id: "azure", used: characters, limit: 1_800_000 },
      { id: "google", used: characters, limit: 450_000 },
    ]);
  }),
);

it.effect("reports every machine translator that failed", () =>
  Effect.gen(function* () {
    const calls = yield* makeCalls;
    const error = yield* withTranslation(
      calls,
      { translationEngine: "machine", machineTranslators: [AZURE, { ...AZURE, id: "azure-2" }] },
      translate({ texts: ["Done."], targetLocale: "zh" }).pipe(Effect.flip),
    );
    assert.strictEqual(
      error.detail,
      "Azure Translator rejected the key: Free quota exceeded. Azure Translator rejected the key: Free quota exceeded.",
    );
  }),
);

it.effect("tests one machine translator even while the model translates turns", () =>
  Effect.gen(function* () {
    const calls = yield* makeCalls;
    const result = yield* withTranslation(
      calls,
      { machineTranslators: [AZURE, { ...GOOGLE, enabled: false, label: "Work Google" }] },
      translate({ texts: ["Done."], targetLocale: "zh-TW", machineTranslatorId: "google" }),
    );
    assert.deepStrictEqual(result, {
      text: "译 Done.",
      texts: ["译 Done."],
      translator: "Work Google",
    });
    const [google, ...rest] = yield* Ref.get(calls.http);
    assert.lengthOf(rest, 0);
    assert.deepInclude(google?.body as object, { target: "zh-TW" });
  }),
);

it.effect("keeps a finished translation, so translating the same text again sends nothing", () =>
  Effect.gen(function* () {
    const calls = yield* makeCalls;
    const [first, again] = yield* withTranslation(
      calls,
      { translationEngine: "machine", machineTranslators: [GOOGLE] },
      Effect.all([
        translate({ texts: ["Done."], targetLocale: "zh" }),
        translate({ texts: ["Done."], targetLocale: "zh" }),
        // Checking a service in settings always reaches it.
        translate({ texts: ["Done."], targetLocale: "zh", machineTranslatorId: "google" }),
      ]),
    );
    assert.deepStrictEqual(again, first);
    assert.lengthOf(yield* Ref.get(calls.http), 2);
  }),
);

it.effect("retries a line whose code the service lost with bare placeholders, then keeps it", () =>
  Effect.gen(function* () {
    const calls = yield* makeCalls;
    const result = yield* withTranslation(
      calls,
      { translationEngine: "machine", machineTranslators: [GOOGLE] },
      translate({
        texts: ["- Read `a.ts`.\n- Drops tags around `b.ts`.\n- Lost `c.ts` twice.", "Done."],
        targetLocale: "zh",
      }),
    );
    assert.deepStrictEqual(result.texts, [
      "- 译 Read `a.ts`.\n- 译 Drops tags around `b.ts`.\n- Lost `c.ts` twice.",
      "译 Done.",
    ]);
    const [, retry, ...rest] = yield* Ref.get(calls.http);
    assert.lengthOf(rest, 0);
    assert.deepStrictEqual(retry?.body, {
      q: ["Drops tags around {{0}}.", "Lost {{0}} twice."],
      target: "zh-CN",
      format: "text",
    });
  }),
);

it.effect("sends no message already written in Chinese", () =>
  Effect.gen(function* () {
    const calls = yield* makeCalls;
    const chinese = "改好了 `TurnTranslation.ts`，Google 的测试也通过了。";
    const [mixed, onlyChinese] = yield* withTranslation(
      calls,
      { translationEngine: "machine", machineTranslators: [GOOGLE] },
      Effect.all([
        translate({ texts: [chinese, "Done."], targetLocale: "zh" }),
        translate({ texts: [chinese], targetLocale: "zh" }),
      ]),
    );
    assert.deepStrictEqual(mixed.texts, [chinese, "译 Done."]);
    assert.deepStrictEqual(onlyChinese.texts, [chinese]);
    const [google, ...rest] = yield* Ref.get(calls.http);
    assert.lengthOf(rest, 0);
    assert.deepStrictEqual(google?.body, { q: ["Done."], target: "zh-CN", format: "html" });
  }),
);

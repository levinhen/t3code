import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderInstanceId, type ModelSelection } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "./TextGeneration.ts";
import * as TurnTranslation from "./TurnTranslation.ts";

const textGenerationSelection = {
  instanceId: ProviderInstanceId.make("fakeapi"),
  model: "fake-model",
};

const withTranslation = <A, E>(
  calls: Ref.Ref<ReadonlyArray<{ prompt: string; modelSelection: ModelSelection }>>,
  effect: Effect.Effect<A, E, TurnTranslation.TurnTranslation>,
) =>
  effect.pipe(
    Effect.provide(
      TurnTranslation.layer.pipe(
        Layer.provide(
          Layer.succeed(TextGeneration.TextGeneration, {
            generateTranscriptionPostProcessing: (input: {
              prompt: string;
              modelSelection: ModelSelection;
            }) =>
              Ref.update(calls, (all) => [...all, input]).pipe(
                Effect.as({ transcription: "\n我来看看。\n<next-message/>\n完成了。\n" }),
              ),
          } as unknown as TextGeneration.TextGeneration["Service"]),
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
          }),
        ),
        Layer.provide(NodeServices.layer),
      ),
    ),
  );

it.effect("translates a turn's messages in order with the text generation model", () =>
  Effect.gen(function* () {
    const calls = yield* Ref.make<
      ReadonlyArray<{ prompt: string; modelSelection: ModelSelection }>
    >([]);
    const result = yield* withTranslation(
      calls,
      Effect.flatMap(TurnTranslation.TurnTranslation, (translation) =>
        translation.translate({
          texts: ["  Let me look.  ", "   ", "Done."],
          targetLocale: "zh",
        }),
      ),
    );
    assert.strictEqual(result.text, "我来看看。\n\n---\n\n完成了。");
    const [call] = yield* Ref.get(calls);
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

it.effect("refuses a turn too long to translate without calling a model", () =>
  Effect.gen(function* () {
    const calls = yield* Ref.make<
      ReadonlyArray<{ prompt: string; modelSelection: ModelSelection }>
    >([]);
    const error = yield* withTranslation(
      calls,
      Effect.flatMap(TurnTranslation.TurnTranslation, (translation) =>
        translation.translate({
          texts: ["a".repeat(40_000), "b".repeat(40_000)],
          targetLocale: "zh",
        }),
      ),
    ).pipe(Effect.flip);
    assert.strictEqual(error.detail, "This turn is too long to translate at once.");
    assert.lengthOf(yield* Ref.get(calls), 0);
  }),
);

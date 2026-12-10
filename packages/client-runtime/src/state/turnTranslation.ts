import {
  type EnvironmentId,
  WS_METHODS,
  type OrchestrationV2ProjectedTurnItem,
  type RunId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Atom, type AtomRegistry } from "effect/reactivity";
import { mFallback, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "./runtime.ts";

export type TurnTranslationState =
  | { readonly status: "idle" }
  | { readonly status: "translating" }
  | {
      readonly status: "translated";
      readonly text: string;
      /** Who wrote it: the machine translation service, or the model's name. */
      readonly translator: string | undefined;
      readonly shown: boolean;
    };

const IDLE: TurnTranslationState = { status: "idle" };

/** What the agent wrote in a run, in order: working notes and answer, without reasoning or tool output. */
export function turnTranslationTexts(
  items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  runId: RunId,
): string[] {
  return items.flatMap(({ item }) =>
    item.type === "assistant_message" && item.runId === runId && item.text.trim().length > 0
      ? [item.text]
      : [],
  );
}

const SCRIPT_OF_LANGUAGE: Readonly<Record<string, RegExp>> = {
  zh: /\p{Script=Han}/gu,
  ja: /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu,
  ko: /\p{Script=Hangul}/gu,
};

/**
 * Whether prose already reads in the language, judged by its script, so translating messages as
 * they land skips them. Only languages with a script of their own can be told apart this way.
 */
export function isWrittenIn(text: string, locale: string): boolean {
  const script = SCRIPT_OF_LANGUAGE[locale.split("-")[0] ?? ""];
  if (script === undefined) return false;
  const prose = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/\S+:\/\/\S+/g, " ");
  const native = prose.match(script)?.length ?? 0;
  // One CJK character carries about as much as one Latin word.
  return native > 0 && native >= (prose.match(/\p{Script=Latin}+/gu)?.length ?? 0);
}

/** What a question card shows, each text once: headers, questions, and option labels and descriptions. */
export function userInputTranslationTexts(
  questions: ReadonlyArray<{
    readonly header: string;
    readonly question: string;
    readonly options: ReadonlyArray<{
      readonly label: string;
      readonly description?: string | undefined;
    }>;
  }>,
): string[] {
  const texts = questions.flatMap((question) => [
    question.header,
    question.question,
    ...question.options.flatMap((option) => [option.label, option.description ?? ""]),
  ]);
  return [...new Set(texts.map((text) => text.trim()).filter((text) => text.length > 0))];
}

export interface UserInputTranslation {
  readonly translator: string | undefined;
  /** Keyed by the trimmed original text. */
  readonly translations: ReadonlyMap<string, string>;
}

/** The model merged or split a question card's texts, so none can be shown in place. */
export class UserInputTranslationMergedError extends Schema.TaggedError<UserInputTranslationMergedError>()(
  "UserInputTranslationMergedError",
  {},
) {}

const NO_USER_INPUT_TRANSLATION: UserInputTranslation = {
  translator: undefined,
  translations: new Map(),
};

/**
 * Translations of whole turns, asked for one turn at a time and kept in memory only, so a reload
 * asks again.
 */
export function createTurnTranslationAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const stateFamily = Atom.family((_key: string) =>
    Atom.make<TurnTranslationState>(IDLE).pipe(Atom.keepAlive),
  );
  const stateAtom = (ref: ScopedThreadRef, runId: RunId) =>
    stateFamily(JSON.stringify([ref.environmentId, ref.threadId, runId]));
  const translate = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:commands:thread:translate-turn",
    tag: WS_METHODS.threadsTranslateTurn,
  });
  const readUsage = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:commands:server:machine-translation-usage",
    tag: WS_METHODS.serverMachineTranslationUsage,
  });
  const usageReadsFamily = Atom.family((_environmentId: string) =>
    Atom.make(0).pipe(Atom.keepAlive),
  );
  /** Characters each machine translator sent this month, read again after every translation. */
  const usageAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      get(usageReadsFamily(environmentId));
      return readUsage.run(get.registry, { environmentId, input: {} });
    }).pipe(Atom.setIdleTTL(60_000)),
  );
  const rereadUsage = (registry: AtomRegistry.AtomRegistry, environmentId: EnvironmentId) => {
    const reads = usageReadsFamily(environmentId);
    registry.set(reads, registry.get(reads) + 1);
  };

  const messageFamily = Atom.family((key: string) => {
    const [environmentId, targetLocale, text] = JSON.parse(key) as [EnvironmentId, string, string];
    return Atom.make((get) =>
      translate
        .run(get.registry, { environmentId, input: { texts: [text], targetLocale } })
        .pipe(Effect.ensuring(Effect.sync(() => rereadUsage(get.registry, environmentId)))),
    ).pipe(Atom.setIdleTTL(10 * 60_000));
  });
  const userInputFamily = Atom.family((key: string) => {
    const [environmentId, targetLocale, texts] = JSON.parse(key) as [
      EnvironmentId,
      string,
      ReadonlyArray<string>,
    ];
    return Atom.make((get) =>
      texts.length === 0
        ? Effect.succeed(NO_USER_INPUT_TRANSLATION)
        : translate.run(get.registry, { environmentId, input: { texts, targetLocale } }).pipe(
            Effect.ensuring(Effect.sync(() => rereadUsage(get.registry, environmentId))),
            Effect.flatMap(({ texts: translated, translator }) =>
              translated?.length === texts.length
                ? Effect.succeed<UserInputTranslation>({
                    translator,
                    translations: new Map(
                      texts.map((text, index) => [text, translated[index] ?? text]),
                    ),
                  })
                : Effect.fail(new UserInputTranslationMergedError()),
            ),
          ),
    ).pipe(Atom.setIdleTTL(10 * 60_000));
  });
  /** Each text of a question card translated on its own, so the card shows them in place. */
  const userInputAtom = (
    environmentId: EnvironmentId,
    targetLocale: string,
    texts: ReadonlyArray<string>,
  ) => userInputFamily(JSON.stringify([environmentId, targetLocale, texts]));

  /**
   * One agent message, translated once something shows it, for threads that translate as they go.
   * A row that scrolls back in reads it again; the server keeps it for reloads and other devices.
   */
  const messageAtom = (environmentId: EnvironmentId, targetLocale: string, text: string) =>
    messageFamily(JSON.stringify([environmentId, targetLocale, text]));

  /** Hides or shows a finished translation; otherwise asks for one. Resolves to a failure to show. */
  const toggle = async (
    registry: AtomRegistry.AtomRegistry,
    input: {
      readonly ref: ScopedThreadRef;
      readonly runId: RunId;
      readonly targetLocale: string;
      readonly items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
    },
  ): Promise<{ readonly failure: unknown } | null> => {
    const atom = stateAtom(input.ref, input.runId);
    const current = registry.get(atom);
    if (current.status === "translating") return null;
    if (current.status === "translated") {
      registry.set(atom, { ...current, shown: !current.shown });
      return null;
    }
    const texts = turnTranslationTexts(input.items, input.runId);
    if (texts.length === 0) return null;
    registry.set(atom, { status: "translating" });
    const result = await runAtomCommand(registry, translate, {
      environmentId: input.ref.environmentId,
      input: { texts, targetLocale: input.targetLocale },
    });
    rereadUsage(registry, input.ref.environmentId);
    if (result._tag === "Success") {
      registry.set(atom, {
        status: "translated",
        text: result.value.text,
        translator: result.value.translator,
        shown: true,
      });
      return null;
    }
    registry.set(atom, IDLE);
    return isAtomCommandInterrupted(result) ? null : { failure: squashAtomCommandFailure(result) };
  };

  /** Translates a sample sentence with one machine translator, as settings do to check its key. */
  const check = async (
    registry: AtomRegistry.AtomRegistry,
    input: {
      readonly environmentId: EnvironmentId;
      readonly machineTranslatorId: string;
      readonly targetLocale: string;
    },
  ): Promise<{ readonly translation: string } | { readonly failure: unknown } | null> => {
    const result = await runAtomCommand(registry, translate, {
      environmentId: input.environmentId,
      input: {
        texts: ["Hello! T3 Code sends this sentence to check that the service translates."],
        targetLocale: input.targetLocale,
        machineTranslatorId: input.machineTranslatorId,
      },
    });
    rereadUsage(registry, input.environmentId);
    if (result._tag === "Success") return { translation: result.value.text };
    return isAtomCommandInterrupted(result) ? null : { failure: squashAtomCommandFailure(result) };
  };

  return { stateAtom, messageAtom, userInputAtom, translate, toggle, check, usageAtom };
}

/** The server's reason a translation failed, when it gave one. */
export function turnTranslationFailureReason(failure: unknown): string | undefined {
  if (typeof failure === "object" && failure !== null && "_tag" in failure) {
    if (
      failure._tag === "TextGenerationError" &&
      "detail" in failure &&
      typeof failure.detail === "string"
    ) {
      return failure.detail;
    }
    if (
      failure._tag === "EnvironmentAuthorizationError" &&
      "message" in failure &&
      typeof failure.message === "string"
    ) {
      return failure.message;
    }
  }
  return undefined;
}

/** A failed translation for the UI: the server's reason when it gave one. */
export function turnTranslationFailureMessage(failure: unknown, resolve: M = mFallback): string {
  return (
    turnTranslationFailureReason(failure) ??
    resolve(msg("Could not translate this turn. Try again."))
  );
}

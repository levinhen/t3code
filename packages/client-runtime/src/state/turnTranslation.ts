import {
  type EnvironmentId,
  WS_METHODS,
  type OrchestrationV2ProjectedTurnItem,
  type RunId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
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
      /** The machine translation service that wrote it; absent when the model did. */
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
    if (result._tag === "Success") return { translation: result.value.text };
    return isAtomCommandInterrupted(result) ? null : { failure: squashAtomCommandFailure(result) };
  };

  return { stateAtom, translate, toggle, check };
}

/** A failed translation for the UI: the server's reason when it gave one. */
export function turnTranslationFailureMessage(failure: unknown, resolve: M = mFallback): string {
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
  return resolve(msg("Could not translate this turn. Try again."));
}

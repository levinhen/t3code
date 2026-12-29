import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ThreadUserInputQuestion } from "@t3tools/client-runtime/state/thread-requests";
import {
  turnTranslationFailureMessage,
  turnTranslationFailureReason,
  userInputTranslationTexts,
} from "@t3tools/client-runtime/state/turn-translation";
import type { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { isWrittenIn } from "@t3tools/contracts/turnTranslation";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import * as Haptics from "expo-haptics";
import { T, useGT, useLocale, useMessages, Var } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { Platform, Pressable, Text, View, type ColorValue } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { appAtomRegistry } from "../../state/atom-registry";
import { threadAutoTranslate } from "../../state/threadAutoTranslate";
import { environmentThreadDetails } from "../../state/threads";
import { turnTranslation } from "../../state/turnTranslation";

interface TurnRef {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly runId: RunId;
}

/** Translates everything the agent wrote in the turn, then shows or hides that translation. */
export function TurnTranslateButton(
  props: TurnRef & {
    readonly iconColor: ColorValue;
    readonly buttonSize: number;
    readonly iconSize: number;
  },
) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useLocale();
  const ref = scopeThreadRef(props.environmentId, props.threadId);
  const permitted = useAtomValue(turnTranslation.translate.permissionAtom(props.environmentId));
  const state = useAtomValue(turnTranslation.stateAtom(ref, props.runId));
  const automatic = useAtomValue(threadAutoTranslate.enabledAtom(ref));
  if (!permitted || automatic) return null;

  const label =
    state.status === "translated"
      ? state.shown
        ? gt`Hide translation`
        : gt`Show translation`
      : state.status === "translating"
        ? gt`Translating…`
        : gt`Translate this turn`;
  const translate = async () => {
    void Haptics.selectionAsync();
    const outcome = await turnTranslation.toggle(appAtomRegistry, {
      ref,
      runId: props.runId,
      targetLocale: locale,
      items: appAtomRegistry.get(environmentThreadDetails.visibleTurnItemsAtom(ref)),
    });
    if (outcome) {
      Dialog.alert(
        gt`Could not translate this turn`,
        turnTranslationFailureMessage(outcome.failure, messages),
      );
    }
  };

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{
        busy: state.status === "translating",
        selected: state.status === "translated" && state.shown,
      }}
      disabled={state.status === "translating"}
      onPress={() => void translate()}
      className="h-7 w-7 items-center justify-center"
      style={[
        Platform.OS === "android" ? { width: props.buttonSize, height: props.buttonSize } : null,
        state.status === "translating" ? { opacity: 0.4 } : null,
      ]}
    >
      <SymbolView
        name="translate"
        size={props.iconSize}
        tintColor={props.iconColor}
        type="monochrome"
      />
    </Pressable>
  );
}

export function TurnTranslationBlock(
  props: TurnRef & { readonly renderMarkdown: (markdown: string) => ReactNode },
) {
  const ref = scopeThreadRef(props.environmentId, props.threadId);
  const state = useAtomValue(turnTranslation.stateAtom(ref, props.runId));
  const automatic = useAtomValue(threadAutoTranslate.enabledAtom(ref));
  if (state.status !== "translated" || !state.shown || automatic) return null;
  return (
    <TranslationCard
      translator={state.translator}
      text={state.text}
      renderMarkdown={props.renderMarkdown}
    />
  );
}

interface MessageTranslationProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly text: string;
  readonly iconColor: ColorValue;
  readonly renderMarkdown: (markdown: string) => ReactNode;
}

/** In a thread that translates as it goes, the translation of one finished agent message. */
export function MessageTranslation(props: MessageTranslationProps) {
  const automatic = useAtomValue(
    threadAutoTranslate.enabledAtom(scopeThreadRef(props.environmentId, props.threadId)),
  );
  if (!automatic || props.text.trim().length === 0) return null;
  return <MessageTranslationGate {...props} />;
}

function MessageTranslationGate(props: MessageTranslationProps) {
  const locale = useLocale();
  const permitted = useAtomValue(turnTranslation.translate.permissionAtom(props.environmentId));
  if (!permitted || isWrittenIn(props.text, locale)) return null;
  return <MessageTranslationResult {...props} locale={locale} />;
}

function MessageTranslationResult(props: MessageTranslationProps & { readonly locale: string }) {
  const gt = useGT();
  const messages = useMessages();
  const atom = turnTranslation.messageAtom(props.environmentId, props.locale, props.text);
  const result = useAtomValue(atom);
  const retry = useAtomRefresh(atom);
  if (AsyncResult.isSuccess(result)) {
    return (
      <TranslationCard
        translator={result.value.translator}
        text={result.value.text}
        renderMarkdown={props.renderMarkdown}
      />
    );
  }
  if (AsyncResult.isFailure(result) && !result.waiting) {
    return (
      <View className="mt-2 flex-row items-center gap-2">
        <SymbolView name="translate" size={12} tintColor={props.iconColor} type="monochrome" />
        <AppText className="min-w-0 flex-1 text-xs text-foreground-secondary">
          <T>Could not translate this message:</T>{" "}
          {turnTranslationFailureMessage(Cause.squash(result.cause), messages)}
        </AppText>
        <Button
          label={gt`Retry`}
          accessibilityLabel={gt`Retry translating this message`}
          tone="text"
          size="compact"
          onPress={retry}
        />
      </View>
    );
  }
  return (
    <View className="mt-2 flex-row items-center gap-2">
      <SymbolView name="translate" size={12} tintColor={props.iconColor} type="monochrome" />
      <AppText className="text-xs text-foreground-secondary">
        <T>Translating…</T>
      </AppText>
    </View>
  );
}

function TranslationCard(props: {
  readonly translator: string | undefined;
  readonly text: string;
  readonly renderMarkdown: (markdown: string) => ReactNode;
}) {
  return (
    <View className="mt-2 rounded-xl border border-border px-3 py-2">
      <Text className="mb-1 font-t3-medium text-xs text-foreground-secondary">
        {props.translator ? (
          <T>
            Translated by <Var>{props.translator}</Var>
          </T>
        ) : (
          <T>Translation</T>
        )}
      </Text>
      {props.renderMarkdown(props.text)}
    </View>
  );
}

/**
 * A question card's wording in the UI language, shown in place of the agent's. Offered unless the
 * questions already read in that language; on from the start in threads that translate as they go.
 */
export function useUserInputTranslation(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  questions: ReadonlyArray<ThreadUserInputQuestion>,
) {
  const locale = useLocale();
  const permitted = useAtomValue(turnTranslation.translate.permissionAtom(environmentId));
  const automatic = useAtomValue(
    threadAutoTranslate.enabledAtom(scopeThreadRef(environmentId, threadId)),
  );
  const [chosen, setChosen] = useState<boolean | null>(null);
  const texts = userInputTranslationTexts(questions);
  const offered = permitted && texts.length > 0 && !isWrittenIn(texts.join("\n\n"), locale);
  const shown = offered && (chosen ?? automatic);
  const atom = turnTranslation.userInputAtom(environmentId, locale, shown ? texts : []);
  const result = useAtomValue(atom);
  const retry = useAtomRefresh(atom);
  const translated = AsyncResult.isSuccess(result) ? result.value : undefined;
  return {
    offered,
    shown,
    toggle: () => {
      void Haptics.selectionAsync();
      setChosen(!shown);
    },
    retry,
    translator: translated?.translator,
    failure:
      shown && AsyncResult.isFailure(result) && !result.waiting
        ? { reason: turnTranslationFailureReason(Cause.squash(result.cause)) }
        : undefined,
    pending: shown && translated === undefined && !AsyncResult.isFailure(result),
    /** The text as the card shows it: translated while the translation is on and ready. */
    text: (original: string) => translated?.translations.get(original.trim()) ?? original,
  };
}

export type UserInputTranslationState = ReturnType<typeof useUserInputTranslation>;

export function UserInputTranslateButton(props: {
  readonly translation: UserInputTranslationState;
}) {
  const gt = useGT();
  const { translation } = props;
  if (!translation.offered) return null;
  const label = translation.shown ? gt`Show the original question` : gt`Translate the question`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy: translation.pending, selected: translation.shown }}
      onPress={translation.toggle}
      className="h-8 w-8 items-center justify-center rounded-full bg-subtle-strong active:opacity-70"
      style={translation.pending ? { opacity: 0.4 } : null}
    >
      <SymbolView
        name="translate"
        size={13}
        tintColorClassName={translation.shown ? "accent-icon" : "accent-icon-subtle"}
        type="monochrome"
      />
    </Pressable>
  );
}

export function UserInputTranslationStatus(props: {
  readonly translation: UserInputTranslationState;
}) {
  const { translation } = props;
  if (!translation.shown) return null;
  return (
    <View className="flex-row items-center gap-2">
      <Text className="min-w-0 flex-1 font-sans text-xs text-foreground-muted">
        {translation.failure ? (
          <>
            <T>Could not translate this question.</T> {translation.failure.reason}
          </>
        ) : translation.pending ? (
          <T>Translating…</T>
        ) : translation.translator ? (
          <T>
            Translated by <Var>{translation.translator}</Var>
          </T>
        ) : (
          <T>Translation</T>
        )}
      </Text>
      {translation.failure ? (
        <Pressable accessibilityRole="button" onPress={translation.retry} className="px-2 py-1">
          <Text className="font-t3-medium text-xs text-foreground-secondary">
            <T>Retry</T>
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

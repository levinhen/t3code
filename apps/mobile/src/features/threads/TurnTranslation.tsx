import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isWrittenIn,
  turnTranslationFailureMessage,
} from "@t3tools/client-runtime/state/turn-translation";
import type { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import * as Haptics from "expo-haptics";
import { T, useGT, useLocale, useMessages, Var } from "gt-react-native";
import type { ReactNode } from "react";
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

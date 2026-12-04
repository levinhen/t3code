import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { turnTranslationFailureMessage } from "@t3tools/client-runtime/state/turn-translation";
import type { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { T, useGT, useLocale, useMessages, Var } from "gt-react-native";
import type { ReactNode } from "react";
import { Platform, Pressable, Text, View, type ColorValue } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import * as Dialog from "../../components/ui/Dialog";
import { appAtomRegistry } from "../../state/atom-registry";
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
  if (!permitted) return null;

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
  const state = useAtomValue(
    turnTranslation.stateAtom(scopeThreadRef(props.environmentId, props.threadId), props.runId),
  );
  if (state.status !== "translated" || !state.shown) return null;
  return (
    <View className="mt-2 rounded-xl border border-border px-3 py-2">
      <Text className="mb-1 font-t3-medium text-xs text-foreground-secondary">
        {state.translator ? (
          <T>
            Translated by <Var>{state.translator}</Var>
          </T>
        ) : (
          <T>Translation</T>
        )}
      </Text>
      {props.renderMarkdown(state.text)}
    </View>
  );
}

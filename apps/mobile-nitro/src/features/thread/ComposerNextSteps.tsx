import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";
import { useMessages } from "../../i18n/messages.ts";
import { openNewChatWithDraft } from "../../navigation/rootNavigation.ts";
import { setComposerDraftText } from "../../state/composerDrafts.ts";
import { beginNewChat, newChatDraftAtom, selectNewChatProject } from "../../state/newChat.ts";
import { orchestrationEnvironment } from "../../state/orchestration.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Icon } from "../../ui/Icon.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { useTheme } from "../../ui/theme.ts";
import type { usePromptSuggestion } from "./usePromptSuggestion.ts";

const NOOP_SELECT = () => {};

export function ComposerNextSteps(props: {
  readonly threadRef: ScopedThreadRef;
  readonly suggestion: NonNullable<ReturnType<typeof usePromptSuggestion>>;
  readonly onSend: (prompt: string) => void;
  readonly onDismiss: () => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const { environmentId, threadId } = props.threadRef;
  const { runId, projectId, steps, persisted } = props.suggestion;
  const dismiss = (step?: number) => {
    props.onDismiss();
    if (!persisted) return;
    void runAtomCommand(
      appAtomRegistry,
      orchestrationEnvironment.v2.recordNextStepActivity,
      {
        environmentId,
        input: {
          threadId,
          runId,
          ...(step === undefined ? { activity: "dismissed" } : { activity: "new_thread", step }),
        },
      },
      { reportFailure: false, reportDefect: false },
    );
  };
  const openDraft = (prompt: string, index: number) => {
    beginNewChat();
    selectNewChatProject(environmentId, projectId);
    const draft = appAtomRegistry.get(newChatDraftAtom);
    if (!draft) return;
    setComposerDraftText(`${environmentId}:${draft.threadId}`, prompt);
    dismiss(index);
    openNewChatWithDraft();
  };
  return (
    <View
      layout={{ paddingLeft: 12, paddingRight: 12, marginBottom: 6, borderWidth: 1 }}
      style={{ background: theme.cardAlt, cornerRadius: 16, borderColor: theme.border }}
    >
      <View layout={{ flexDirection: "row", alignItems: "center" }}>
        <Text fontSize={12} fontWeight="medium" color={theme.muted} layout={{ flex: 1 }}>
          {steps.length === 1 ? m(msg("Next step")) : m(msg("Next steps"))}
        </Text>
        <View layout={{ width: 40, height: 40, alignItems: "center", justifyContent: "center" }}>
          <Icon name="xmark" size={14} color={theme.muted} />
          <MenuOverlay
            items={[]}
            onSelect={NOOP_SELECT}
            accessibilityTitle={m(msg("Dismiss suggested next steps"))}
            onPress={() => dismiss()}
          />
        </View>
      </View>
      {steps.map(({ prompt, newThread }, index) => (
        <View
          key={prompt}
          layout={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            minHeight: 44,
            paddingTop: 6,
            paddingBottom: 6,
          }}
        >
          <Icon
            name={newThread ? "square.and.pencil" : "arrow.up.circle"}
            size={16}
            color={theme.iconSubtle}
          />
          <Text fontSize={15} color={theme.foreground} numberOfLines={2} layout={{ flex: 1 }}>
            {prompt}
          </Text>
          {newThread ? (
            <Text fontSize={12} color={theme.muted}>
              {m(msg("New thread"))}
            </Text>
          ) : null}
          <MenuOverlay
            items={[]}
            onSelect={NOOP_SELECT}
            accessibilityTitle={
              newThread ? m(msg`Start in a new thread: ${{ prompt }}`) : m(msg`Send: ${{ prompt }}`)
            }
            onPress={() => (newThread ? openDraft(prompt, index) : props.onSend(prompt))}
          />
        </View>
      ))}
    </View>
  );
}

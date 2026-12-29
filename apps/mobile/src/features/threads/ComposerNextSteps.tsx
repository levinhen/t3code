import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { OrchestrationV2NextStep, OrchestrationV2PromptSuggestion } from "@t3tools/contracts/orchestrationV2";
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useAtomCommand } from "../../state/use-atom-command";
import { createNewTaskDraft, setComposerDraftText } from "../../state/use-composer-drafts";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { setNewTaskGroupChoice } from "./new-task-group-choice";

export function ComposerNextSteps(props: {
  readonly thread: EnvironmentThreadShell;
  readonly suggestion: NonNullable<OrchestrationV2PromptSuggestion>;
  readonly steps: ReadonlyArray<OrchestrationV2NextStep>;
  readonly onSend: (prompt: string) => void;
  readonly onDismiss: () => void;
}) {
  const gt = useGT();
  const selectDetail = useSelectWorkspaceDetail();
  const record = useAtomCommand(orchestrationEnvironment.v2.recordNextStepActivity, {
    reportFailure: false,
    reportDefect: false,
  });
  const { environmentId, id: threadId, projectId, taskGroupId } = props.thread;
  const dismiss = (step?: number) => {
    props.onDismiss();
    if (!props.suggestion.nextSteps?.length) return;
    void record({
      environmentId,
      input: {
        threadId,
        runId: props.suggestion.runId,
        ...(step === undefined ? { activity: "dismissed" } : { activity: "new_thread", step }),
      },
    });
  };
  const openDraft = (prompt: string, index: number) => {
    const draftId = createNewTaskDraft({ environmentId, projectId });
    if (taskGroupId) setNewTaskGroupChoice(draftId, { kind: "existing", taskGroupId });
    setComposerDraftText(draftId, prompt);
    dismiss(index);
    selectDetail({ name: "Thread", params: { draft: { environmentId, projectId, draftId } } });
  };
  return (
    <View className="mb-2 rounded-2xl border border-border bg-screen px-3">
      <View className="flex-row items-center justify-between">
        <Text className="text-xs font-t3-medium text-foreground-muted">
          {props.steps.length === 1 ? gt`Next step` : gt`Next steps`}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Dismiss suggested next steps`}
          className="-mr-2 size-9 items-center justify-center active:opacity-60"
          hitSlop={4}
          onPress={() => dismiss()}
        >
          <SymbolView name="xmark" size={14} tintColorClassName="accent-icon-subtle" />
        </Pressable>
      </View>
      {props.steps.map(({ prompt, newThread }, index) => (
        <Pressable
          key={prompt}
          accessibilityRole="button"
          accessibilityLabel={
            newThread ? gt`Start in a new thread: ${{ prompt }}` : gt`Send: ${{ prompt }}`
          }
          className="min-h-11 flex-row items-center gap-2 border-t border-border py-2 active:opacity-60"
          onPress={() => (newThread ? openDraft(prompt, index) : props.onSend(prompt))}
        >
          <SymbolView
            name={newThread ? "square.and.pencil" : "arrow.up.circle"}
            size={16}
            tintColorClassName="accent-icon-subtle"
          />
          <Text numberOfLines={2} className="min-w-0 flex-1 text-sm text-foreground">
            {prompt}
          </Text>
          {newThread ? (
            <Text className="text-xs text-foreground-muted">{gt`New thread`}</Text>
          ) : null}
        </Pressable>
      ))}
    </View>
  );
}

import {
  CommandId,
  type ModelSelection,
  type OrchestrationV2AppThread,
  type OrchestrationV2Command,
  ProviderInstanceId,
  isListedThreadLineage,
} from "@t3tools/contracts";
import { leadingComposerModelMentions } from "@t3tools/shared/composerModelMentions";
import { derive } from "@t3tools/provider-core/server/IdAllocator";

type MessageCommand = Extract<OrchestrationV2Command, { type: "message.dispatch" }>;

export function userDirectedSubthreads(command: MessageCommand, thread: OrchestrationV2AppThread) {
  if (
    command.createdBy !== "user" ||
    (command.creationSource !== "web" && command.creationSource !== "mobile") ||
    command.guestMessageId !== undefined ||
    command.senderThreadId !== undefined ||
    command.notification !== undefined ||
    command.manualContinuationOfRunId !== undefined ||
    command.idleCompaction !== undefined ||
    !isListedThreadLineage(thread.lineage)
  )
    return null;
  const { targets, body } = leadingComposerModelMentions(command.text);
  if (targets.length === 0) return null;
  return {
    body,
    targets: targets.map((target, index) => {
      const commandId = CommandId.make(`${command.commandId}:direct-child:${index}`);
      const modelSelection: ModelSelection = {
        instanceId: ProviderInstanceId.make(target.instanceId),
        model: target.model,
      };
      return {
        commandId,
        modelSelection,
        threadId: derive.delegatedTaskThread({ commandId }),
        messageId: derive.delegatedTaskMessage({ commandId }),
        taskId: derive.delegatedTaskNode({ commandId }),
        turnItemId: derive.delegatedTaskTurnItem({ commandId }),
      };
    }),
  };
}

import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { interruptSteerTarget } from "@t3tools/client-runtime/state/thread-workflows";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

export function InterruptSteerButton(props: {
  readonly threadRef: ScopedThreadRef;
  readonly messageId: MessageId;
}) {
  const gt = useGT();
  const m = useMessages();
  const [busy, setBusy] = useState(false);
  const canOperate = useEnvironmentScope(
    props.threadRef.environmentId,
    AuthOrchestrationOperateScope,
  );
  const interrupt = useAtomCommand(threadEnvironment.interruptSteer);
  const projection = useAtomValue(
    environmentThreadDetails.quietThreadAtom(props.threadRef),
  )?.projection;
  const input = interruptSteerTarget(projection, props.messageId);
  if (!canOperate || !input) return null;

  const send = async () => {
    if (busy) return;
    setBusy(true);
    const result = await interrupt({ environmentId: props.threadRef.environmentId, input });
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      Dialog.alert(
        gt`Could not interrupt and send`,
        errorDisplayMessage(squashAtomCommandFailure(result), m) ?? gt`Try again.`,
      );
    }
  };

  return (
    <View className="mt-1">
      <Button
        size="compact"
        tone="secondary"
        label={gt`Interrupt and send`}
        accessibilityHint={gt`Stop the current turn and send unread steers in order, ahead of queued messages.`}
        loading={busy}
        onPress={send}
      />
    </View>
  );
}

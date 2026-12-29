import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { interruptSteerTarget } from "@t3tools/client-runtime/state/thread-workflows";
import type { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useMessages } from "gt-react";
import { SquareIcon } from "lucide-react";
import { useState } from "react";

import { useQuietThreadProjection } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";

export function InterruptSteerButton(props: {
  readonly threadRef: ScopedThreadRef;
  readonly messageId: MessageId;
}) {
  const gt = useGT();
  const m = useMessages();
  const [busy, setBusy] = useState(false);
  const interrupt = useAtomCommand(threadEnvironment.interruptSteer);
  const projection = useQuietThreadProjection(props.threadRef)?.projection;
  const input = interruptSteerTarget(projection, props.messageId);
  if (!input) return null;

  const send = async () => {
    if (busy) return;
    setBusy(true);
    const result = await interrupt({ environmentId: props.threadRef.environmentId, input });
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: gt`Could not interrupt and send`,
        description: errorDisplayMessage(squashAtomCommandFailure(result), m) ?? gt`Try again.`,
      });
    }
  };

  return (
    <SharedTooltipTrigger
      label={gt`Stop the current turn and send unread steers in order, ahead of queued messages.`}
      render={<Button size="xs" variant="outline" disabled={busy} onClick={send} />}
    >
      <SquareIcon aria-hidden className="size-3 fill-current" />
      {gt`Interrupt and send`}
    </SharedTooltipTrigger>
  );
}

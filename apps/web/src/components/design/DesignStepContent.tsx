import type { DesignStage } from "@t3tools/shared/designStudio";

import { DesignBrief } from "./DesignBrief";
import { DesignDirections } from "./DesignDirections";
import { DesignHandoff } from "./DesignHandoff";
import { DesignRefine } from "./DesignRefine";
import type { DesignSelection } from "./useDesignSelection";
import type { DesignThread } from "./useDesignThread";

/** What the open step shows beside the conversation. */
export default function DesignStepContent(props: {
  readonly thread: DesignThread;
  readonly selection: DesignSelection;
  readonly stage: DesignStage;
  readonly onOpen: (stage: DesignStage) => void;
  readonly onShowConversation: () => void;
}) {
  const { stage, onOpen, ...step } = props;
  switch (stage) {
    case "brief":
      return <DesignBrief {...step} />;
    case "directions":
      return <DesignDirections {...step} onContinue={() => onOpen("refine")} />;
    case "refine":
      return <DesignRefine {...step} onHandOff={() => onOpen("handoff")} />;
    case "handoff":
      return <DesignHandoff thread={step.thread} onBack={() => onOpen("refine")} />;
  }
}

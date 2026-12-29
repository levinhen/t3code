import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import type { SideChatParentPanel } from "~/lib/sideChatPane";
import { useShowDesignConversation } from "~/state/designs";

import ChatView from "../ChatView";
import { type DesignComposer, DesignComposerContext } from "./designComposer";

/** The design thread's chat beside its page. */
export function DesignConversation(props: {
  readonly threadRef: ScopedThreadRef;
  readonly composer: DesignComposer;
}) {
  const { threadRef, composer } = props;
  const showFull = useShowDesignConversation(threadRef);
  // The diff panel and the terminal drawer belong to the full thread view, so both lead there.
  const panel: SideChatParentPanel = {
    hostRef: threadRef,
    openToolDiff: () => showFull(true),
    runShellCommand: () => showFull(true),
  };
  return (
    // The attribute is how the embedded chat knows the keyboard is meant for it.
    <div data-side-chat-pane className="flex min-h-0 flex-1 flex-col">
      <DesignComposerContext value={composer}>
        <ChatView
          environmentId={threadRef.environmentId}
          threadId={threadRef.threadId}
          routeKind="server"
          embedded={panel}
        />
      </DesignComposerContext>
    </div>
  );
}

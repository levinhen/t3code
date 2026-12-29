import type { Design } from "@t3tools/contracts/designs";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { designProgress } from "@t3tools/shared/designStudio";
import { T } from "gt-react";
import { lazy, Suspense, useState } from "react";

import { Button } from "../ui/button";
import { DesignLoading, DesignPageVersions, DesignWorkspace } from "./DesignWorkspace";
import { useDesignSelection } from "./useDesignSelection";
import { type DesignThread, useDesignThread } from "./useDesignThread";

// Only the canvas loads on demand. The chat must not sit under a Suspense boundary that is still
// loading: React delays the first reveal, and Tiptap destroys an editor not mounted at once.
const DesignCanvas = lazy(() => import("./DesignCanvas"));
const DesignHandoff = lazy(() => import("./DesignHandoff"));

/** A design thread's own screen: a canvas with the brief, every round and the page. */
export function DesignPage(props: {
  readonly threadRef: ScopedThreadRef;
  readonly design: Design;
}) {
  const thread = useDesignThread(props.threadRef.environmentId, props.design);
  return thread === null ? <DesignLoading /> : <LoadedDesignPage thread={thread} />;
}

function LoadedDesignPage({ thread }: { readonly thread: DesignThread }) {
  const { design, shell, threadRef } = thread;
  const { picked } = designProgress(design.steps);
  const [handingOff, setHandingOff] = useState(false);
  const selection = useDesignSelection(thread);
  return (
    <>
      <DesignWorkspace
        threadRef={threadRef}
        title={design.title ?? shell.title}
        composer={selection.composer}
        actions={
          picked === null ? null : (
            <>
              <DesignPageVersions thread={thread} />
              <Button
                size="xs"
                disabled={thread.agent.type === "working"}
                onClick={() => setHandingOff(true)}
              >
                <T context="button: gives the finished design to an agent that builds it">
                  Have an agent build it
                </T>
              </Button>
            </>
          )
        }
        renderCanvas={(showConversation) => (
          <DesignCanvas
            thread={thread}
            selection={selection}
            onShowConversation={showConversation}
          />
        )}
      />
      {handingOff ? (
        <Suspense>
          <DesignHandoff thread={thread} onClose={() => setHandingOff(false)} />
        </Suspense>
      ) : null}
    </>
  );
}

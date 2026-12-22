import type { DesignRequest } from "@t3tools/shared/designStudio";
import { designPagePath, designProgress } from "@t3tools/shared/designStudio";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { HtmlTweaks } from "../files/HtmlTweaks";
import { Button } from "../ui/button";
import { canAskDesign, DesignFooter } from "./DesignFooter";
import { ScaledDesignPreview } from "./DesignPreview";
import { useDesignFile, type DesignThread } from "./useDesignThread";

const PHONE_WIDTH = 390;

/** Step 3: the chosen page with its controls, and changes only an agent can make. */
export function DesignRefine(props: {
  readonly thread: DesignThread;
  readonly onShowConversation: () => void;
  readonly onHandOff: () => void;
}) {
  const { thread } = props;
  const { design } = thread;
  const gt = useGT();
  const [words, setWords] = useState("");
  const path = designPagePath(design);
  const file = useDesignFile(thread, path);
  const { phone } = designProgress(design.steps);
  const canAsk = canAskDesign(thread);
  const ask = async (request: DesignRequest) => {
    if (await thread.request({ ...request, words })) setWords("");
  };
  return (
    <>
      <div className="@container flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1 flex-col @3xl:flex-row">
          <HtmlTweaks
            target={{
              environmentId: thread.threadRef.environmentId,
              cwd: thread.cwd,
              relativePath: path,
            }}
            contents={thread.canWrite ? file.contents : null}
            side={{ disabled: thread.agent.type === "working" }}
          >
            <div className="flex min-h-0 min-w-0 flex-1 gap-3 p-3">
              <div className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-border">
                <ScaledDesignPreview thread={thread} path={path} title={gt`Desktop`} />
              </div>
              {phone ? (
                <div className="flex aspect-9/19 max-h-full w-1/4 max-w-[390px] shrink-0 flex-col self-start overflow-hidden rounded-2xl border border-border">
                  <ScaledDesignPreview
                    thread={thread}
                    path={path}
                    title={gt`Phone`}
                    pageWidth={PHONE_WIDTH}
                  />
                </div>
              ) : null}
            </div>
          </HtmlTweaks>
        </div>
      </div>
      <DesignFooter
        thread={thread}
        onShowConversation={props.onShowConversation}
        words={words}
        onWordsChange={setWords}
        placeholder={gt`Or say what to change`}
        onSend={() => void ask({ type: "edit", change: "words" })}
      >
        <Button disabled={thread.agent.type === "working"} onClick={props.onHandOff}>
          <T>Done, hand it off</T>
        </Button>
        <Button
          variant="outline"
          disabled={!canAsk || phone}
          onClick={() => void ask({ type: "edit", change: "phone" })}
        >
          <T>Add the phone layout</T>
        </Button>
        <Button
          variant="outline"
          disabled={!canAsk}
          onClick={() => void ask({ type: "edit", change: "bolder" })}
        >
          <T>Bolder</T>
        </Button>
        <Button
          variant="outline"
          disabled={!canAsk}
          onClick={() => void ask({ type: "edit", change: "calmer" })}
        >
          <T>Calmer</T>
        </Button>
        <Button
          variant="outline"
          disabled={!canAsk}
          onClick={() => void ask({ type: "round", from: "page" })}
        >
          <T>Three more from this</T>
        </Button>
      </DesignFooter>
    </>
  );
}

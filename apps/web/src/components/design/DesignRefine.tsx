import type { DesignRequest } from "@t3tools/shared/designStudio";
import { designPagePath, designProgress } from "@t3tools/shared/designStudio";
import { T, useGT } from "gt-react";
import { MousePointerClickIcon } from "lucide-react";

import { HtmlPickContext } from "../files/htmlPickContext";
import { HtmlTweaks } from "../files/HtmlTweaks";
import { Button } from "../ui/button";
import { Toggle } from "../ui/toggle";
import { DesignFooter } from "./DesignFooter";
import { ScaledDesignPreview } from "./DesignPreview";
import { canAskDesign, type DesignSelection } from "./useDesignSelection";
import { useDesignFile, type DesignThread } from "./useDesignThread";

const PHONE_WIDTH = 390;

/** Step 3: the chosen page, controls for a selected part, and changes only an agent can make. */
export function DesignRefine(props: {
  readonly thread: DesignThread;
  readonly selection: DesignSelection;
  readonly onShowConversation: () => void;
  readonly onHandOff: () => void;
}) {
  const { thread, selection } = props;
  const { parts, picking } = selection;
  const { design } = thread;
  const gt = useGT();
  const path = designPagePath(design);
  const file = useDesignFile(thread, path);
  const { phone } = designProgress(design.steps);
  const canAsk = canAskDesign(thread);
  const ask = (request: DesignRequest) => void selection.ask({ ...request, parts });
  const picker = {
    picking,
    picked: parts.map(({ selector }) => selector),
    onPick: selection.pickPart,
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
            side={{
              open: selection.controlsOpen,
              disabled: thread.agent.type === "working",
              onClose: selection.closeControls,
            }}
          >
            <HtmlPickContext value={picker}>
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
            </HtmlPickContext>
          </HtmlTweaks>
        </div>
      </div>
      <DesignFooter
        thread={thread}
        onShowConversation={props.onShowConversation}
        next={{
          label: gt`Done, hand it off`,
          disabled: thread.agent.type === "working",
          onClick: props.onHandOff,
        }}
      >
        <Toggle
          size="sm"
          variant="outline"
          pressed={picking}
          disabled={!canAsk || file.contents === null}
          onPressedChange={selection.setPicking}
        >
          <MousePointerClickIcon />
          <T context="button: clicks on the page then select its elements">Select on the page</T>
        </Toggle>
        <Button
          size="sm"
          variant="outline"
          disabled={!canAsk || phone || parts.length > 0}
          onClick={() => ask({ type: "edit", change: "phone" })}
        >
          <T>Add the phone layout</T>
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!canAsk}
          onClick={() => ask({ type: "edit", change: "bolder" })}
        >
          <T>Bolder</T>
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!canAsk}
          onClick={() => ask({ type: "edit", change: "calmer" })}
        >
          <T>Calmer</T>
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!canAsk}
          onClick={() => ask({ type: "round", from: "page" })}
        >
          <T>Three more from this</T>
        </Button>
      </DesignFooter>
    </>
  );
}

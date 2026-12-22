import type { DesignRequest } from "@t3tools/shared/designStudio";
import { designPagePath, designProgress } from "@t3tools/shared/designStudio";
import { type HtmlPick, htmlPickName } from "@t3tools/shared/htmlPick";
import { T, useGT } from "gt-react";
import { MousePointerClickIcon } from "lucide-react";
import { useRef, useState } from "react";

import { HtmlPickContext } from "../files/htmlPickContext";
import { HtmlTweaks } from "../files/HtmlTweaks";
import { Button } from "../ui/button";
import { Toggle } from "../ui/toggle";
import { canAskDesign, DesignFooter, hasDesignWords } from "./DesignFooter";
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
  const [picking, setPicking] = useState(false);
  const [parts, setParts] = useState<ReadonlyArray<HtmlPick>>([]);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const path = designPagePath(design);
  const file = useDesignFile(thread, path);
  const { phone, picked } = designProgress(design.steps);
  const canAsk = canAskDesign(thread);
  const ask = async (request: DesignRequest) => {
    if (!(await thread.request({ ...request, parts }))) return;
    setParts([]);
    setPicking(false);
  };
  const togglePart = (part: HtmlPick) =>
    setParts((current) => {
      const others = current.filter(({ selector }) => selector !== part.selector);
      return others.length < current.length ? others : [...current, part];
    });
  const selecting = picking && canAsk;
  const picker = {
    picking: selecting,
    picked: parts.map(({ selector }) => selector),
    onPick: (part: HtmlPick) => {
      togglePart(part);
      inputRef.current?.focus();
    },
  };
  const hasWords = hasDesignWords(thread);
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
        inputRef={inputRef}
        selection={parts.map((part) => ({
          key: part.selector,
          label: htmlPickName(part),
          onRemove: () => togglePart(part),
        }))}
        {...(selecting ? { selectionHint: gt`Click the parts you want to change` } : {})}
        placeholder={
          parts.length > 0
            ? gt`Say what to change in what you selected`
            : gt`Say what to change in ${{ letter: picked?.letter ?? "" }}`
        }
        next={
          hasWords || parts.length > 0
            ? {
                label:
                  parts.length > 0
                    ? gt`Change what I selected`
                    : gt`Change ${{ letter: picked?.letter ?? "" }}`,
                disabled: !canAsk || !hasWords,
                onClick: () => void ask({ type: "edit", change: "words" }),
              }
            : {
                label: gt`Done, hand it off`,
                disabled: thread.agent.type === "working",
                onClick: props.onHandOff,
              }
        }
      >
        <Toggle
          size="sm"
          variant="outline"
          pressed={selecting}
          disabled={!canAsk || file.contents === null}
          onPressedChange={setPicking}
        >
          <MousePointerClickIcon />
          <T context="button: clicks on the page then select its elements">Select on the page</T>
        </Toggle>
        <Button
          size="sm"
          variant="outline"
          disabled={!canAsk || phone || parts.length > 0}
          onClick={() => void ask({ type: "edit", change: "phone" })}
        >
          <T>Add the phone layout</T>
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!canAsk}
          onClick={() => void ask({ type: "edit", change: "bolder" })}
        >
          <T>Bolder</T>
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!canAsk}
          onClick={() => void ask({ type: "edit", change: "calmer" })}
        >
          <T>Calmer</T>
        </Button>
        <Button
          size="sm"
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

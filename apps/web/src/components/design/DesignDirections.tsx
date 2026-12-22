import {
  DESIGN_LETTERS,
  designPagePath,
  designProgress,
  designVariantPath,
} from "@t3tools/shared/designStudio";
import type { DesignRequest } from "@t3tools/shared/designStudio";
import { T, useGT, useMessages } from "gt-react";
import { Maximize2Icon, XIcon } from "lucide-react";
import { useState } from "react";

import { textDirection } from "~/textDirection";

import { applyDesign } from "../files/designFile";
import { Button } from "../ui/button";
import { Dialog, DialogPopup } from "../ui/dialog";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { canAskDesign, DesignFooter } from "./DesignFooter";
import { DesignPreview, ScaledDesignPreview } from "./DesignPreview";
import { designStepText } from "./designTrail";
import { useDesignFile, type DesignThread } from "./useDesignThread";

const pageTitle = (html: string) =>
  new DOMParser().parseFromString(html, "text/html").title.replace(/\s+/g, " ").trim();

/** Step 2: a round's variants side by side. One goes on; two can be mixed. */
export function DesignDirections(props: {
  readonly thread: DesignThread;
  readonly onShowConversation: () => void;
  /** The page is made from the variant already, so there is nothing to record. */
  readonly onContinue: () => void;
}) {
  const { thread } = props;
  const { design } = thread;
  const gt = useGT();
  const m = useMessages();
  const { rounds, picked } = designProgress(design.steps);
  // Both hold only for the rounds they were made in: a new one opens by itself, with no choice.
  const [opened, setOpened] = useState<{ readonly rounds: number; readonly round: number }>();
  const [chosen, setChosen] = useState<{ round: number; letters: ReadonlyArray<string> }>();
  const [words, setWords] = useState("");
  const [continuing, setContinuing] = useState(false);
  const [enlarged, setEnlarged] = useState<string | null>(null);
  const round = opened?.rounds === rounds ? opened.round : rounds;
  const inOrderChosen = chosen?.round === round ? chosen.letters : [];
  const letters = [...inOrderChosen].sort();
  const paths = DESIGN_LETTERS.map((letter) => designVariantPath(design, round, letter));
  // Fixed calls, one per letter: a round always has the same three files.
  const files = {
    A: useDesignFile(thread, paths[0]!),
    B: useDesignFile(thread, paths[1]!),
    C: useDesignFile(thread, paths[2]!),
  };
  const missing = DESIGN_LETTERS.flatMap((letter, index) =>
    files[letter].contents === null && !files[letter].loading ? [paths[index]!] : [],
  );
  const canAsk = canAskDesign(thread);
  const toggle = (letter: string) =>
    setChosen({
      round,
      letters: inOrderChosen.includes(letter)
        ? inOrderChosen.filter((other) => other !== letter)
        : [...inOrderChosen, letter].slice(-2),
    });
  const ask = async (from: Extract<DesignRequest, { type: "round" }>["from"]) => {
    const sent = await thread.request({
      type: "round",
      from,
      words,
      ...(from === "fresh" ? {} : { variants: { round, letters } }),
    });
    if (sent) setWords("");
  };
  const continueWith = async (letter: string) => {
    if (picked?.round === round && picked.letter === letter) return props.onContinue();
    setContinuing(true);
    const applied = await applyDesign(
      {
        environmentId: thread.threadRef.environmentId,
        cwd: thread.cwd,
        relativePath: designPagePath(design),
      },
      { _tag: "Variant", relativePath: designVariantPath(design, round, letter) },
    );
    if (applied) await thread.record({ _tag: "Pick", round, letter });
    setContinuing(false);
  };
  const [first, second] = letters;
  const asked = design.steps.find((step) => step._tag === "Round" && step.round === round);
  const askedText = asked === undefined ? null : designStepText(asked, m);
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3">
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 text-xs text-muted-foreground">
          {rounds > 1 ? (
            <ToggleGroup
              aria-label={gt`Round`}
              className="flex-wrap"
              value={[String(round)]}
              onValueChange={([next]) => {
                if (next !== undefined) setOpened({ rounds, round: Number(next) });
              }}
            >
              {Array.from({ length: rounds }, (_, index) => String(index + 1)).map((value) => (
                <Toggle key={value} value={value} aria-label={gt`Round ${{ round: value }}`}>
                  {value}
                </Toggle>
              ))}
            </ToggleGroup>
          ) : null}
          {askedText === null ? null : (
            <span className="min-w-0 truncate" dir={textDirection(askedText)}>
              {askedText}
            </span>
          )}
          <span>
            <T>Pick one to go on, or two to mix.</T>
          </span>
        </div>
        <div className="grid min-h-0 flex-1 auto-rows-[minmax(20rem,1fr)] grid-cols-[repeat(auto-fit,minmax(min(17rem,100%),1fr))] gap-3">
          {DESIGN_LETTERS.map((letter, index) => {
            const file = files[letter];
            const title = file.contents === null ? "" : pageTitle(file.contents);
            const selected = letters.includes(letter);
            return (
              <section
                key={letter}
                aria-label={gt`Variant ${{ letter }}`}
                data-selected={selected || undefined}
                className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-border data-selected:border-primary data-selected:ring-1 data-selected:ring-inset data-selected:ring-primary"
              >
                <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border/60 pr-1.5 pl-3 text-xs">
                  <span className="font-semibold">{letter}</span>
                  <span
                    className="min-w-0 flex-1 truncate text-muted-foreground"
                    dir={textDirection(title)}
                  >
                    {title}
                  </span>
                  <SharedTooltipTrigger
                    label={gt`Enlarge`}
                    render={
                      <Button
                        size="icon-xs"
                        variant="ghost-muted"
                        aria-label={gt`Enlarge variant ${{ letter }}`}
                        disabled={file.contents === null}
                        onClick={() => setEnlarged(letter)}
                      />
                    }
                  >
                    <Maximize2Icon />
                  </SharedTooltipTrigger>
                </div>
                {file.contents === null ? (
                  <div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">
                    {file.loading || thread.agent.type === "working" ? (
                      <Spinner size="md" />
                    ) : (
                      <T>Not made yet</T>
                    )}
                  </div>
                ) : (
                  <div className="relative flex min-h-0 flex-1 flex-col">
                    <ScaledDesignPreview thread={thread} path={paths[index]!} title={letter} />
                    {/* A framed page keeps its clicks, so the choice sits over it. */}
                    <button
                      type="button"
                      aria-pressed={selected}
                      aria-label={gt`Choose variant ${{ letter }}`}
                      className="absolute inset-0 cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                      onClick={() => toggle(letter)}
                    />
                  </div>
                )}
              </section>
            );
          })}
        </div>
      </div>
      <DesignFooter
        thread={thread}
        missing={missing}
        onShowConversation={props.onShowConversation}
        words={words}
        onWordsChange={setWords}
        placeholder={gt`Or say it, such as: the colors of B with a smaller title`}
        onSend={() => void ask("words")}
      >
        <Button
          disabled={!thread.canWrite || !thread.canOperate || letters.length !== 1 || continuing}
          onClick={() => first !== undefined && void continueWith(first)}
        >
          {continuing ? <Spinner /> : null}
          {letters.length === 1 ? gt`Go on with ${{ letter: first }}` : gt`Pick one to go on`}
        </Button>
        <Button
          variant="outline"
          disabled={!canAsk || letters.length !== 2}
          onClick={() => void ask("mix")}
        >
          {letters.length === 2 ? gt`Mix ${{ first }} and ${{ second }}` : gt`Mix two`}
        </Button>
        <Button
          variant="outline"
          disabled={!canAsk || letters.length !== 1}
          onClick={() => void ask("near")}
        >
          {letters.length === 1
            ? gt`Three more like ${{ letter: first }}`
            : gt`Three more like one`}
        </Button>
        <Button variant="outline" disabled={!canAsk} onClick={() => void ask("fresh")}>
          <T>Three new ones</T>
        </Button>
      </DesignFooter>
      {enlarged === null ? null : (
        <Dialog open onOpenChange={(open) => !open && setEnlarged(null)}>
          <DialogPopup
            variant="media"
            aria-label={gt`Variant ${{ letter: enlarged }}`}
            showCloseButton={false}
            bottomStickOnMobile={false}
            className="row-start-1"
          >
            <div className="flex h-[min(88vh,calc(100vh-96px))] w-[min(94vw,1440px)] flex-col overflow-hidden rounded-xl bg-background shadow-2xl ring-1 ring-border/70">
              <div className="flex shrink-0 items-center gap-2 border-b px-4 py-2.5">
                <span className="min-w-0 flex-1 truncate text-sm font-medium">
                  {gt`Variant ${{ letter: enlarged }}`}
                </span>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt({ context: "button, closes the dialog" })`Close`}
                  onClick={() => setEnlarged(null)}
                >
                  <XIcon />
                </Button>
              </div>
              <DesignPreview
                thread={thread}
                path={designVariantPath(design, round, enlarged)}
                title={enlarged}
              />
            </div>
          </DialogPopup>
        </Dialog>
      )}
    </>
  );
}

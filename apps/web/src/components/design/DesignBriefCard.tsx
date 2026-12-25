import { designQuestionsPath, readDesignQuestions } from "@t3tools/shared/designStudio";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { observeResize } from "~/lib/observeResize";
import { textDirection } from "~/textDirection";

import { Button } from "../ui/button";
import { Toggle } from "../ui/toggle";
import { BRIEF_BOTTOM, BRIEF_SCALE } from "./designCanvasLayout";
import { CanvasLabel } from "./DesignFrame";
import { canAskDesign, type DesignSelection } from "./useDesignSelection";
import { useDesignFile, type DesignThread } from "./useDesignThread";

/** Where the design starts: the agent's questions, and later what the user picked. */
export function DesignBriefCard(props: {
  readonly thread: DesignThread;
  readonly selection: DesignSelection;
  readonly width: number;
  readonly onHeight: (height: number) => void;
}) {
  const { thread, selection, width, onHeight } = props;
  const { steps } = thread.design;
  const first = steps.find((step) => step._tag === "Round");
  const gt = useGT();
  return (
    <div
      ref={(element) => {
        if (element === null) return;
        return observeResize(element, () => onHeight(element.offsetHeight));
      }}
      className="pointer-events-auto absolute left-0 -translate-y-full cursor-default"
      style={{ top: BRIEF_BOTTOM, width }}
    >
      <div className="rounded-xl border bg-card px-6 py-5" style={{ zoom: BRIEF_SCALE }}>
        {first === undefined ? (
          <BriefQuestions thread={thread} selection={selection} />
        ) : (
          <>
            <p
              className="text-base font-medium"
              dir={textDirection(thread.design.title ?? thread.shell.title)}
            >
              {thread.design.title ?? thread.shell.title}
            </p>
            {first.answers === undefined ? null : (
              <dl className="mt-4 grid grid-cols-[repeat(auto-fit,minmax(18rem,1fr))] gap-x-8 gap-y-4">
                {first.answers.map(({ question, answer }) => (
                  <div key={question}>
                    <dt className="text-sm text-muted-foreground" dir={textDirection(question)}>
                      {question}
                    </dt>
                    <dd className="mt-1 text-base" dir={textDirection(answer)}>
                      {answer}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </>
        )}
      </div>
      {first === undefined ? null : (
        <CanvasLabel name={gt({ context: "design canvas: what the page is for" })`Brief`} text="" />
      )}
    </div>
  );
}

/** The agent's questions about the brief, answered by picking. All of them are optional. */
function BriefQuestions(props: {
  readonly thread: DesignThread;
  readonly selection: DesignSelection;
}) {
  const { thread, selection } = props;
  const [answers, setAnswers] = useState<Readonly<Record<string, string | undefined>>>({});
  const file = useDesignFile(thread, designQuestionsPath(thread.design));
  const questions = file.contents === null ? [] : readDesignQuestions(file.contents);
  const start = () =>
    void selection.ask({
      type: "round",
      from: "brief",
      answers: questions.flatMap(({ question }) => {
        const answer = answers[question];
        return answer === undefined ? [] : [{ question, answer }];
      }),
    });
  return (
    <div className="flex flex-col gap-6">
      <p className="text-sm text-muted-foreground">
        {questions.length > 0 ? (
          <T>Pick what fits. Leave out what you have no opinion on.</T>
        ) : thread.agent.type === "working" || thread.agent.type === "asking" ? (
          <T>
            The agent reads your brief and the project first, then asks what would change the design
            most.
          </T>
        ) : (
          <T>There are no questions. Say what matters to you, or go straight on.</T>
        )}
      </p>
      {questions.map(({ question, options }) => (
        <fieldset key={question}>
          <legend className="mb-2.5 text-base font-medium" dir={textDirection(question)}>
            {question}
          </legend>
          <div className="flex flex-wrap gap-2">
            {options.map((option) => (
              <Toggle
                key={option}
                variant="outline"
                className="max-w-full"
                pressed={answers[question] === option}
                onPressedChange={(pressed) =>
                  setAnswers((current) => ({
                    ...current,
                    [question]: pressed ? option : undefined,
                  }))
                }
              >
                <span className="min-w-0 truncate px-1">{option}</span>
              </Toggle>
            ))}
          </div>
        </fieldset>
      ))}
      <Button className="self-start" disabled={!canAskDesign(thread)} onClick={start}>
        <T>Show three directions</T>
      </Button>
    </div>
  );
}

import { designQuestionsPath, readDesignQuestions } from "@t3tools/shared/designStudio";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { Toggle } from "../ui/toggle";
import { canAskDesign, DesignFooter } from "./DesignFooter";
import { useDesignFile, type DesignThread } from "./useDesignThread";

/** Step 1: the agent's questions about the brief, answered by picking. All of them are optional. */
export function DesignBrief(props: {
  readonly thread: DesignThread;
  readonly onShowConversation: () => void;
}) {
  const { thread } = props;
  const gt = useGT();
  const [answers, setAnswers] = useState<Readonly<Record<string, string | undefined>>>({});
  const [words, setWords] = useState("");
  const path = designQuestionsPath(thread.design);
  const file = useDesignFile(thread, path);
  const questions = file.contents === null ? [] : readDesignQuestions(file.contents);
  const canAsk = canAskDesign(thread);
  const start = () =>
    void thread.request({
      type: "round",
      from: "brief",
      answers: questions.flatMap(({ question }) => {
        const answer = answers[question];
        return answer === undefined ? [] : [{ question, answer }];
      }),
      words,
    });
  return (
    <>
      <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-2xl flex-col gap-6 px-6 py-8">
          <p className="text-sm text-muted-foreground">
            {questions.length > 0 ? (
              <T>Pick what fits. Leave out what you have no opinion on.</T>
            ) : thread.agent.type === "working" ? (
              <T>
                The agent reads your brief and the project first, then asks what would change the
                design most.
              </T>
            ) : (
              <T>There are no questions. Add what matters to you, or go straight on.</T>
            )}
          </p>
          {questions.map(({ question, options }) => (
            <fieldset key={question} className="flex flex-col gap-2.5">
              <legend className="mb-2.5 text-base font-medium">{question}</legend>
              <div className="flex flex-wrap gap-2">
                {options.map((option) => (
                  <Toggle
                    key={option}
                    variant="outline"
                    pressed={answers[question] === option}
                    onPressedChange={(pressed) =>
                      setAnswers((current) => ({
                        ...current,
                        [question]: pressed ? option : undefined,
                      }))
                    }
                  >
                    <span className="max-w-[70vw] truncate px-1">{option}</span>
                  </Toggle>
                ))}
              </div>
            </fieldset>
          ))}
        </div>
      </div>
      <DesignFooter
        thread={thread}
        onShowConversation={props.onShowConversation}
        words={words}
        onWordsChange={setWords}
        placeholder={gt`Anything else it should know`}
        onSend={start}
        column
      >
        <Button disabled={!canAsk} onClick={start}>
          <T>Show three directions</T>
        </Button>
      </DesignFooter>
    </>
  );
}

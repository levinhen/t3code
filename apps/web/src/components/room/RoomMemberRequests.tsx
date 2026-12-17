import { useAtomValue } from "@effect/atom-react";
import {
  buildPendingUserInputAnswers,
  type PendingUserInputDraftAnswer,
  togglePendingUserInputOptionSelection,
} from "@t3tools/client-runtime/state/pending-user-input";
import type { ThreadPendingUserInput } from "@t3tools/client-runtime/state/thread-requests";
import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { T, Var } from "gt-react";
import { ExternalLinkIcon } from "lucide-react";
import { useState } from "react";

import { derivePendingApprovals, derivePendingUserInputs } from "../../session-logic";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { ChildApproval } from "../chat/ChildThreadApprovals";
import { ComposerPendingUserInputPanel } from "../chat/ComposerPendingUserInputPanel";
import { Button } from "../ui/button";

export interface RoomRequestingMember {
  readonly threadId: ThreadId;
  /** How the room names it, such as "Opus 5.5 xh". */
  readonly name: string;
  readonly pendingApproval: boolean;
  readonly pendingQuestion: boolean;
}

/**
 * Approvals and questions members wait on, answered from the room. A question that needs more
 * than its options, such as a written answer or a file, is answered in the member's thread.
 */
export function RoomMemberRequests(props: {
  readonly environmentId: EnvironmentId;
  readonly members: ReadonlyArray<RoomRequestingMember>;
  readonly canOperate: boolean;
}) {
  const asking = props.members.filter((member) => member.pendingApproval || member.pendingQuestion);
  if (asking.length === 0) return null;
  return (
    <div
      className="mx-auto flex max-h-80 w-full max-w-3xl flex-col gap-2 overflow-y-auto px-4 pb-2"
      data-testid="room-member-requests"
    >
      {asking.map((member) => (
        <MemberRequests
          key={member.threadId}
          thread={{ environmentId: props.environmentId, threadId: member.threadId }}
          name={member.name}
          canOperate={props.canOperate}
        />
      ))}
    </div>
  );
}

function MemberRequests(props: {
  readonly thread: ScopedThreadRef;
  readonly name: string;
  readonly canOperate: boolean;
}) {
  const requests = useAtomValue(environmentThreadDetails.pendingRequestsAtom(props.thread));
  if (requests === null) return null;
  const question = derivePendingUserInputs(requests.userInputs)[0];
  return (
    <>
      {derivePendingApprovals(requests.approvals).map((approval) => (
        <ChildApproval
          key={approval.requestId}
          entry={{ thread: props.thread, title: props.name, approval }}
        />
      ))}
      {question === undefined ? null : (
        <MemberQuestion
          key={question.requestId}
          thread={props.thread}
          name={props.name}
          prompt={question}
          canOperate={props.canOperate}
        />
      )}
    </>
  );
}

function MemberQuestion(props: {
  readonly thread: ScopedThreadRef;
  readonly name: string;
  readonly prompt: ThreadPendingUserInput;
  readonly canOperate: boolean;
}) {
  const { thread, prompt } = props;
  const [answers, setAnswers] = useState<Record<string, PendingUserInputDraftAnswer>>({});
  const [questionIndex, setQuestionIndex] = useState(0);
  const [responding, setResponding] = useState(false);
  const respond = useOrchestrationCommand(threadEnvironment.respondToUserInput, {
    reportFailure: true,
  });
  const dismiss = useAtomCommand(threadEnvironment.dismissUserInput, { reportFailure: true });
  const last = questionIndex >= prompt.questions.length - 1;
  const activeQuestion = prompt.questions[questionIndex];
  const answered =
    activeQuestion !== undefined &&
    (answers[activeQuestion.id]?.selectedOptionValues?.length ?? 0) > 0;
  const advance = () => {
    if (!last) {
      setQuestionIndex(questionIndex + 1);
      return;
    }
    void submit();
  };
  const submit = async () => {
    const resolved = buildPendingUserInputAnswers(prompt.questions, answers);
    if (resolved === null || responding) return;
    setResponding(true);
    await respond({
      environmentId: thread.environmentId,
      input: { threadId: thread.threadId, requestId: prompt.requestId, answers: resolved },
    });
    setResponding(false);
  };
  return (
    <section className="flex flex-col gap-1 rounded-lg border bg-background p-2">
      <p className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
        <span className="min-w-0 truncate">
          <T>
            <Var>{props.name}</Var> is asking you
          </T>
        </span>
        <Link
          to="/$environmentId/$threadId"
          params={{ environmentId: thread.environmentId, threadId: thread.threadId }}
          className="ms-auto inline-flex shrink-0 items-center gap-1 hover:text-foreground"
        >
          <T>Answer in its thread</T>
          <ExternalLinkIcon aria-hidden className="size-3" />
        </Link>
      </p>
      <ComposerPendingUserInputPanel
        pendingUserInputs={[prompt]}
        cwd={undefined}
        threadRef={thread}
        disabled={!props.canOperate}
        respondingRequestIds={responding ? [prompt.requestId] : []}
        answers={answers}
        questionIndex={questionIndex}
        onToggleOption={(questionId, optionValue) => {
          const question = prompt.questions.find((candidate) => candidate.id === questionId);
          if (question === undefined) return false;
          setAnswers((current) => ({
            ...current,
            [questionId]: togglePendingUserInputOptionSelection(
              question,
              current[questionId],
              optionValue,
            ),
          }));
          return true;
        }}
        onAdvance={advance}
        onDismiss={(requestId) =>
          void dismiss({
            environmentId: thread.environmentId,
            input: { threadId: thread.threadId, requestId },
          })
        }
      />
      {/* A single choice moves on by itself; several choices wait for this. */}
      {activeQuestion?.multiSelect === true ? (
        <div className="flex justify-end">
          <Button
            size="xs"
            disabled={!props.canOperate || responding || !answered}
            onClick={advance}
          >
            {last ? <T>Send answers</T> : <T>Next question</T>}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

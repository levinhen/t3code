import type { NodeId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, Var } from "gt-react";
import { useLayoutEffect, useRef, useState } from "react";

import { requestAnswer, useMemberTasks, useThreadMemberFilter } from "~/state/threadMembers";
import { RoomAvatar } from "../room/RoomSpeaker";
import { Button } from "../ui/button";
import { useThreadSpeakers } from "./threadSpeakers";

/** How much of an answer has to show before it counts as seen, in pixels. */
const SEEN_HEIGHT = 48;

const withId = (ids: ReadonlySet<NodeId>, id: NodeId): ReadonlySet<NodeId> =>
  ids.has(id) ? ids : new Set([...ids, id]);

/**
 * Says that a model finished answering somewhere out of view and leads there. Only for answers
 * that finish while the thread is open, so mount it per thread. `bottom` clears the composer.
 */
export function MemberAnsweredPill(props: {
  readonly threadRef: ScopedThreadRef;
  readonly bottom: number;
}) {
  const { threadRef, bottom } = props;
  const tasks = useMemberTasks(threadRef);
  const speakers = useThreadSpeakers(threadRef);
  const filter = useThreadMemberFilter(threadRef);
  const laneRef = useRef<HTMLDivElement>(null);
  const [started, setStarted] = useState<ReadonlySet<NodeId>>(new Set());
  const [seen, setSeen] = useState<ReadonlySet<NodeId>>(new Set());
  const working = tasks.filter((task) => task.phase === "working" && !started.has(task.id));
  if (working.length > 0) setStarted(new Set([...started, ...working.map((task) => task.id)]));
  const answered = tasks.findLast(
    (task) =>
      task.phase === "answered" &&
      started.has(task.id) &&
      !seen.has(task.id) &&
      // The details card counts the answers a filter hides.
      (filter === null || filter.shown.includes(task.member)),
  );
  const answeredId = answered?.id;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only the DOM knows whether the answer is on screen: the list draws rows near the viewport and scrolls without rendering
  useLayoutEffect(() => {
    const wall = laneRef.current?.closest("[data-thread-chat-wall]");
    if (answeredId === undefined || !wall) return;
    const check = () => {
      const answer = wall.querySelector(`[data-member-answer="${CSS.escape(answeredId)}"]`);
      if (!answer) return;
      const view = wall.getBoundingClientRect();
      const rect = answer.getBoundingClientRect();
      const shown = Math.min(rect.bottom, view.bottom - bottom) - Math.max(rect.top, view.top);
      if (shown >= Math.min(SEEN_HEIGHT, rect.height))
        setSeen((current) => withId(current, answeredId));
    };
    check();
    // Scroll events do not bubble, so the wall listens on the way down.
    wall.addEventListener("scroll", check, { capture: true, passive: true });
    return () => wall.removeEventListener("scroll", check, { capture: true });
  }, [laneRef, answeredId, bottom]);
  const speaker = answered && speakers?.get(answered.member);
  return (
    <div
      ref={laneRef}
      className="chat-scroll-to-bottom pointer-events-none absolute z-30 flex justify-end px-4 py-1.5"
      style={{ bottom }}
    >
      {answered && speaker ? (
        <Button
          size="sm-pill"
          variant="glass"
          className="pointer-events-auto"
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => {
            setSeen((current) => withId(current, answered.id));
            requestAnswer(threadRef, answered.id);
          }}
        >
          <RoomAvatar speaker={speaker} size="sm" />
          <T>
            <Var>{speaker.name}</Var> answered, view it
          </T>
        </Button>
      ) : null}
    </div>
  );
}

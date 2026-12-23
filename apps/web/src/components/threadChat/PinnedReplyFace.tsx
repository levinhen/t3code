import type { LegendListRef } from "@legendapp/list/react";
import { type RefObject, useEffect, useEffectEvent, useRef, useState } from "react";

import type { MessagesTimelineRow } from "../chat/MessagesTimeline.logic";
import type { ChatReply } from "./threadChat.logic";
import { REPLY_FACE_SIZE, ReplyFace } from "./ThreadChatRow";
import type { ThreadSpeakers } from "./threadSpeakers";

/** The space a reply's last row leaves below it, where the face stops too. */
const SPACE_BELOW_REPLY = 14;

/**
 * Who is speaking, while the row that opens the reply is above the timeline: the face stays at the
 * top left and leaves with the reply's last row. The list draws a reply as many rows and drops the
 * ones out of view, so the row's own face cannot stick by itself.
 */
export function PinnedReplyFace(props: {
  readonly listRef: RefObject<LegendListRef | null>;
  readonly scrollNode: HTMLElement;
  readonly replies: ReadonlyMap<string, ChatReply>;
  readonly speakers: ThreadSpeakers;
}) {
  const { listRef, replies, scrollNode, speakers } = props;
  const [pinned, setPinned] = useState<ChatReply | null>(null);
  const lineRef = useRef<HTMLDivElement>(null);
  const faceRef = useRef<HTMLDivElement>(null);
  const coveredRef = useRef<HTMLElement | null>(null);

  const place = useEffectEvent((replies: ReadonlyMap<string, ChatReply>) => {
    const face = faceRef.current;
    const line = lineRef.current?.getBoundingClientRect().top;
    const found =
      face && line !== undefined
        ? findPinned(listRef.current, replies, line, face.offsetHeight)
        : null;
    if (coveredRef.current !== (found?.rowFace ?? null)) {
      if (coveredRef.current) coveredRef.current.dataset.threadFace = "";
      if (found?.rowFace) found.rowFace.dataset.threadFace = "pinned";
      coveredRef.current = found?.rowFace ?? null;
    }
    if (face && found) face.style.transform = `translateY(${found.shift}px)`;
    setPinned(found?.reply ?? null);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the list's scroll position and the rows it moves, which live outside React
  useEffect(() => {
    let frame: number | null = null;
    // The list reports moved rows before it has moved them.
    const placeNextFrame = () => {
      frame ??= requestAnimationFrame(() => {
        frame = null;
        place(replies);
      });
    };
    const placeNow = () => place(replies);
    const state = listRef.current?.getState();
    const stops = [
      state?.listen("lastPositionUpdate", placeNextFrame),
      state?.listen("totalSize", placeNextFrame),
    ];
    scrollNode.addEventListener("scroll", placeNow, { passive: true });
    placeNextFrame();
    return () => {
      scrollNode.removeEventListener("scroll", placeNow);
      for (const stop of stops) stop?.();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [listRef, scrollNode, replies]);

  const speaker = pinned === null ? undefined : speakers.get(pinned.speaker);
  return (
    <div
      aria-hidden
      className="chat-composer-lane pointer-events-none absolute inset-0 overflow-clip pt-3"
    >
      <div ref={lineRef} className="chat-content-lane">
        <div ref={faceRef} className={REPLY_FACE_SIZE} data-pinned-reply-face="">
          {pinned === null || speaker === undefined ? null : (
            <ReplyFace reply={pinned} speaker={speaker} />
          )}
        </div>
      </div>
    </div>
  );
}

/** The reply that runs across `line`, once its own face is above it. */
function findPinned(
  list: LegendListRef | null,
  replies: ReadonlyMap<string, ChatReply>,
  line: number,
  size: number,
) {
  const state = list?.getState();
  if (!state) return null;
  const replyAt = (index: number) => {
    const row = state.data[index] as MessagesTimelineRow | undefined;
    return row && replies.get(row.id);
  };
  const bottomAt = (index: number) => state.elementAtIndex(index)?.getBoundingClientRect().bottom;

  let index = Math.max(0, state.startBuffered);
  while (index <= state.endBuffered && (bottomAt(index) ?? line) <= line) index += 1;
  if (index > state.endBuffered) return null;

  let first = index;
  while (replyAt(first)?.start === false) first -= 1;
  const reply = replyAt(first);
  if (reply === undefined) return null;
  const opening: HTMLElement | null | undefined = state.elementAtIndex(first);
  const rowFace = opening?.querySelector<HTMLElement>("[data-thread-face]") ?? null;
  if (rowFace && rowFace.getBoundingClientRect().top >= line) return null;

  const room = line + size + SPACE_BELOW_REPLY;
  let last = index;
  while (replyAt(last)?.end === false && (bottomAt(last) ?? room) < room) last += 1;
  const bottom = replyAt(last)?.end ? (bottomAt(last) ?? room) : room;
  return { reply, rowFace, shift: Math.min(0, bottom - room) };
}

import { mergeAttributes, Node } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { createContext, use } from "react";

import { cn } from "~/lib/utils";
import { type RoomSpeaker, roomSpeakerLabel } from "./room.logic";
import { RoomAvatar, roomNameColor } from "./RoomSpeaker";

export const ROOM_MENTION_NODE = "roomMention";

/** The room's members, which mention chips name; a chip outlives its member as `@handle`. */
export const RoomMentionSpeakersContext = createContext<ReadonlyArray<RoomSpeaker>>([]);

function RoomMentionView({ node }: NodeViewProps) {
  const speakers = use(RoomMentionSpeakersContext);
  const handle = String(node.attrs.handle);
  const speaker = speakers.find((candidate) => candidate.handle === handle);
  return (
    <NodeViewWrapper
      as="span"
      className="mx-0.5 inline-flex max-w-64 items-center gap-1 rounded-full bg-secondary py-px ps-0.5 pe-2 align-middle text-xs font-medium text-secondary-foreground [.ProseMirror-selectednode>&]:ring-2 [.ProseMirror-selectednode>&]:ring-ring"
      data-room-mention={handle}
    >
      {speaker === undefined ? (
        `@${handle}`
      ) : (
        <>
          <RoomAvatar speaker={speaker} size="xs" />
          <span className={cn("truncate", roomNameColor(speaker))}>
            {roomSpeakerLabel(speaker)}
          </span>
        </>
      )}
    </NodeViewWrapper>
  );
}

/** A member mentioned in the room composer: a chip that reads as its name and sends `@handle`. */
export const RoomMentionExtension = Node.create({
  name: ROOM_MENTION_NODE,
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return { handle: { default: "" } };
  },
  parseHTML() {
    return [{ tag: "span[data-room-mention]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["span", mergeAttributes({ "data-room-mention": "" }, HTMLAttributes)];
  },
  renderText({ node }) {
    return `@${String(node.attrs.handle)}`;
  },
  addNodeView() {
    return ReactNodeViewRenderer(RoomMentionView);
  },
});

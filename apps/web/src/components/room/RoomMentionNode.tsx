import { mergeAttributes, Node } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { createContext, use } from "react";

import type { RoomSpeaker } from "./room.logic";
import { RoomMentionPill } from "./RoomSpeaker";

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
      className="mx-0.5 inline-flex rounded-full align-middle [.ProseMirror-selectednode>&]:ring-2 [.ProseMirror-selectednode>&]:ring-ring"
      data-room-mention={handle}
    >
      <RoomMentionPill handle={handle} speaker={speaker} />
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

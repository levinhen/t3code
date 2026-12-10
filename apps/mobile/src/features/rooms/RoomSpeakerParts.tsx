import { roomTitlePrefix } from "@t3tools/client-runtime/state/room-presentation";
import { View } from "react-native";

import { ProviderIcon } from "../../components/ProviderIcon";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import type { RoomSpeaker } from "./room-logic";

// Literal class names, so the style compiler finds them. Ordered so the first members differ most.
const TONES = [
  { text: "text-sky-500", background: "bg-sky-500/15" },
  { text: "text-orange-500", background: "bg-orange-500/15" },
  { text: "text-emerald-500", background: "bg-emerald-500/15" },
  { text: "text-fuchsia-500", background: "bg-fuchsia-500/15" },
  { text: "text-amber-500", background: "bg-amber-500/15" },
  { text: "text-violet-500", background: "bg-violet-500/15" },
  { text: "text-teal-500", background: "bg-teal-500/15" },
  { text: "text-rose-500", background: "bg-rose-500/15" },
  { text: "text-lime-500", background: "bg-lime-500/15" },
  { text: "text-indigo-500", background: "bg-indigo-500/15" },
] as const;

const toneOf = (tone: number | null) => (tone === null ? null : TONES[tone % TONES.length]!);

/** A member's name color: members of one model share a name, so the color tells them apart. */
export function roomNameClassName(speaker: Pick<RoomSpeaker, "tone">): string {
  return toneOf(speaker.tone)?.text ?? "text-foreground";
}

export function RoomAvatar(props: {
  readonly speaker: Pick<RoomSpeaker, "handle" | "driver" | "tone">;
  readonly size?: number;
}) {
  const size = props.size ?? 28;
  return (
    <View
      accessible={false}
      className={cn(
        "items-center justify-center rounded-full",
        toneOf(props.speaker.tone)?.background ?? "bg-subtle",
      )}
      style={{ width: size, height: size }}
    >
      {props.speaker.driver === null ? (
        <Text className="font-t3-bold text-xs uppercase text-foreground-muted">
          {props.speaker.handle.slice(0, 1)}
        </Text>
      ) : (
        <ProviderIcon provider={props.speaker.driver} size={Math.round(size * 0.55)} />
      )}
    </View>
  );
}

/** A member's name with the start of its thread title, as one line. */
export function RoomSpeakerLine(props: {
  readonly speaker: RoomSpeaker;
  readonly className?: string;
}) {
  const { speaker } = props;
  return (
    <Text numberOfLines={1} className={cn("min-w-0 shrink text-xs", props.className)}>
      <Text className={cn("font-t3-medium", roomNameClassName(speaker))}>{speaker.name}</Text>
      {speaker.title === null ? null : (
        <Text className="text-foreground-muted">{` (${roomTitlePrefix(speaker.title)})`}</Text>
      )}
    </Text>
  );
}

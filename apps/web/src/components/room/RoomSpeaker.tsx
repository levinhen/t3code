import { cn } from "~/lib/utils";
import type { ProviderInstanceEntry } from "~/providerInstances";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";

// Literal class names, so Tailwind finds them. Ordered so the first members differ the most.
const TONES = [
  { name: "text-sky-600 dark:text-sky-400", ring: "border-sky-500" },
  { name: "text-orange-600 dark:text-orange-400", ring: "border-orange-500" },
  { name: "text-emerald-600 dark:text-emerald-400", ring: "border-emerald-500" },
  { name: "text-fuchsia-600 dark:text-fuchsia-400", ring: "border-fuchsia-500" },
  { name: "text-amber-700 dark:text-amber-400", ring: "border-amber-500" },
  { name: "text-violet-600 dark:text-violet-400", ring: "border-violet-500" },
  { name: "text-teal-600 dark:text-teal-400", ring: "border-teal-500" },
  { name: "text-rose-600 dark:text-rose-400", ring: "border-rose-500" },
  { name: "text-lime-700 dark:text-lime-400", ring: "border-lime-500" },
  { name: "text-indigo-600 dark:text-indigo-400", ring: "border-indigo-500" },
] as const;

const toneOf = (tone: number | null) => (tone === null ? null : TONES[tone % TONES.length]!);

/** The text color of a member's name; plain for one no longer there. */
export function roomNameColor(speaker: Pick<AvatarSpeaker, "tone">): string {
  return toneOf(speaker.tone)?.name ?? "text-foreground";
}

export interface AvatarSpeaker {
  readonly handle: string;
  /** Its place in the join order, which picks its name color. Null for one no longer there. */
  readonly tone: number | null;
  readonly provider:
    | Pick<
        ProviderInstanceEntry,
        "driverKind" | "displayName" | "accentColor" | "acpRegistryAgentId" | "acpRegistryIconUrl"
      >
    | undefined;
}

export function RoomAvatar(props: {
  readonly speaker: AvatarSpeaker;
  readonly size?: "xs" | "sm";
  readonly className?: string;
}) {
  const { provider } = props.speaker;
  const size = props.size ?? "md";
  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full border bg-card",
        size === "xs" ? "size-4" : size === "sm" ? "size-5" : "size-8",
        toneOf(props.speaker.tone)?.ring,
        props.className,
      )}
    >
      {provider === undefined ? (
        <span
          className={cn(
            "font-semibold text-muted-foreground uppercase",
            size === "md" ? "text-xs" : "text-4xs",
          )}
        >
          {props.speaker.handle.slice(0, 1)}
        </span>
      ) : (
        <ProviderInstanceIcon
          driverKind={provider.driverKind}
          displayName={provider.displayName}
          accentColor={provider.accentColor}
          acpRegistryAgentId={provider.acpRegistryAgentId}
          acpRegistryIconUrl={provider.acpRegistryIconUrl}
          iconClassName={size === "xs" ? "size-2.5" : size === "sm" ? "size-3" : "size-4.5"}
        />
      )}
    </span>
  );
}

import { toServerClock } from "@t3tools/client-runtime/clock";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type CSSProperties, useState } from "react";

import { observeVisibleAnimation } from "../../lib/visibleAnimation";

const LINES = [0.55, 0.85, 0.4, 1, 0.65, 0.9, 0.45, 0.75, 0.6];

/** Beside the label of a running compaction. */
export function CompactionPress() {
  return (
    <span
      ref={observeVisibleAnimation}
      aria-hidden
      className="flex h-3 shrink-0 gap-0.75 self-center motion-reduce:hidden"
    >
      {LINES.map((line, index) => (
        <span
          key={line}
          data-compaction-line
          className="h-full w-0.5 rounded-full bg-primary"
          style={{ "--compaction-index": index, "--compaction-line": line } as CSSProperties}
        />
      ))}
    </span>
  );
}

/** Ends that arrive later than this, or were already there when the thread opened, do not play. */
const JUST_ENDED_MS = 4_000;

/** Plays once behind the row of a compaction that just ended. */
export function CompactionSqueeze(props: {
  readonly environmentId: EnvironmentId;
  readonly endedAtMs: number;
  /** Share of the context that is left. */
  readonly kept: number;
}) {
  const [playing, setPlaying] = useState(
    () => toServerClock(props.environmentId, Date.now()) - props.endedAtMs < JUST_ENDED_MS,
  );
  if (!playing) return null;
  return (
    <span
      aria-hidden
      data-compaction-squeeze
      className="pointer-events-none absolute inset-0 border-e-2 border-primary bg-primary/20 motion-reduce:hidden"
      style={{ "--compaction-kept": props.kept } as CSSProperties}
      onAnimationEnd={() => setPlaying(false)}
    />
  );
}

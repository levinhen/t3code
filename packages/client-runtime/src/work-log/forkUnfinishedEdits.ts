import { type M, msg, part, plural } from "gt-i18n";
import type { WorkLogPresentationEntry } from "./presentation.ts";

/** An edit that was stopped or declined, so "Changed N files" must not count it. */
export function isUnfinishedEdit(entry: WorkLogPresentationEntry): boolean {
  return entry.toolLifecycleStatus === "stopped" || entry.toolLifecycleStatus === "declined";
}

/** Counts the calls, not their files: an approved edit can be stopped after part of it is written. */
export function unfinishedEditLabels(
  entries: ReadonlyArray<WorkLogPresentationEntry>,
  resolve: M,
): string[] {
  const declined = entries.filter((entry) => entry.toolLifecycleStatus === "declined").length;
  const stopped = entries.length - declined;
  const labels: string[] = [];
  if (stopped > 0) {
    labels.push(
      resolve(
        msg`${plural(
          { count: stopped },
          {
            one: part`Stopped ${{ count: stopped }} edit`,
            other: part`Stopped ${{ count: stopped }} edits`,
          },
        )}`,
      ),
    );
  }
  if (declined > 0) {
    labels.push(
      resolve(
        msg`${plural(
          { count: declined },
          {
            one: part`Declined ${{ count: declined }} edit`,
            other: part`Declined ${{ count: declined }} edits`,
          },
        )}`,
      ),
    );
  }
  return labels;
}

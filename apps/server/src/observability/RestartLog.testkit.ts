import * as Effect from "effect/Effect";

import * as RestartLog from "./RestartLog.ts";

/** Collects what a scenario would write to the restart log. */
export const makeRestartLogRecorder = () => {
  const entries: Array<RestartLog.RestartLogEntry> = [];
  return {
    entries,
    provide: Effect.provideService(RestartLog.RestartLog, {
      record: (entry) => Effect.sync(() => void entries.push(entry)),
    }),
  };
};

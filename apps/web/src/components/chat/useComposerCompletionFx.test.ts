import { RunId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { observeRunCompletion } from "./useComposerCompletionFx";

const first = RunId.make("run-1");
const next = RunId.make("run-2");

describe("observeRunCompletion", () => {
  it.each([
    {
      name: "starts watching the running run",
      watched: null,
      observation: {
        runningRunId: first,
        latestRun: { runId: first, status: "running" },
        latestRunSettled: false,
      },
      expected: { watchedRunId: first, completed: false },
    },
    {
      name: "waits while the runtime cleared but the run has not settled",
      watched: first,
      observation: {
        runningRunId: null,
        latestRun: { runId: first, status: "running" },
        latestRunSettled: false,
      },
      expected: { watchedRunId: first, completed: false },
    },
    {
      name: "fires once the watched run settles as completed",
      watched: first,
      observation: {
        runningRunId: null,
        latestRun: { runId: first, status: "completed" },
        latestRunSettled: true,
      },
      expected: { watchedRunId: null, completed: true },
    },
    {
      name: "stays quiet for a stopped run",
      watched: first,
      observation: {
        runningRunId: null,
        latestRun: { runId: first, status: "interrupted" },
        latestRunSettled: true,
      },
      expected: { watchedRunId: null, completed: false },
    },
    {
      name: "stays quiet for a run that finished before the view saw it running",
      watched: null,
      observation: {
        runningRunId: null,
        latestRun: { runId: first, status: "completed" },
        latestRunSettled: true,
      },
      expected: { watchedRunId: null, completed: false },
    },
    {
      name: "drops the watch when a newer run takes the latest slot",
      watched: first,
      observation: {
        runningRunId: null,
        latestRun: { runId: next, status: "queued" },
        latestRunSettled: false,
      },
      expected: { watchedRunId: null, completed: false },
    },
  ])("$name", ({ watched, observation, expected }) => {
    expect(observeRunCompletion(watched, observation)).toEqual(expected);
  });
});

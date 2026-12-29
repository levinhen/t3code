import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import { ProviderThreadId, RunId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

import { continuesRun, isMemberIdle, needsReprime } from "./roomRuns.ts";

describe("isMemberIdle", () => {
  it.each([
    [{ activeRunId: null, status: "completed", pendingRuntimeRequest: null }, true],
    [{ activeRunId: null, status: "idle", pendingRuntimeRequest: null }, true],
    [{ activeRunId: RunId.make("r"), status: "running", pendingRuntimeRequest: null }, false],
    [{ activeRunId: null, status: "queued", pendingRuntimeRequest: null }, false],
  ] as const)("%o is idle: %s", (shell, idle) => {
    expect(isMemberIdle(shell)).toBe(idle);
  });
});

describe("needsReprime", () => {
  const instance = ProviderInstanceId.make("codex");
  const contextRun = (id: string, ordinal: number, fields: object = {}) => ({
    id: RunId.make(id),
    ordinal,
    status: "completed" as const,
    startedAt: null as never,
    freshContext: undefined,
    providerThreadId: ProviderThreadId.make("pt-1"),
    providerInstanceId: instance,
    ...fields,
  });
  const started = { startedAt: DateTime.makeUnsafe("2026-11-30T00:00:00.000Z") };

  it.each([
    ["the member had no delivery yet", null, [], false, true],
    [
      "nothing changed",
      "r1",
      [contextRun("r1", 1, started), contextRun("r2", 2, started)],
      false,
      false,
    ],
    ["the conversation was compacted", "r1", [contextRun("r1", 1, started)], true, true],
    [
      "a fresh-context run started",
      "r1",
      [contextRun("r1", 1, started), contextRun("r2", 2, { ...started, freshContext: true })],
      false,
      true,
    ],
    [
      "the provider session changed",
      "r1",
      [
        contextRun("r1", 1, started),
        contextRun("r2", 2, { ...started, providerThreadId: ProviderThreadId.make("pt-2") }),
      ],
      false,
      true,
    ],
    ["the anchor run is out of reach", "r0", [contextRun("r1", 1, started)], false, true],
  ] as const)("when %s: %s", (_name, anchor, runs, compacted, expected) => {
    expect(
      needsReprime({
        anchorRunId: anchor === null ? null : RunId.make(anchor),
        runs: runs as never,
        compactedSinceAnchor: compacted,
      }),
    ).toBe(expected);
  });
});

describe("continuesRun", () => {
  const run = (id: string, fields: object = {}) => ({ id: RunId.make(id), ...fields });
  const runs = [
    run("a"),
    run("b", { restartContinuationOfRunId: RunId.make("a") }),
    run("c", { usageLimitContinuationOfRunId: RunId.make("b") }),
    run("d", { manualContinuationOfRunId: RunId.make("c") }),
  ];

  it("follows restarts and usage-limit resumes back to the run", () => {
    expect(continuesRun(runs, RunId.make("c"), RunId.make("a"))).toBe(true);
    expect(continuesRun(runs, RunId.make("a"), RunId.make("a"))).toBe(true);
  });

  it("does not count a manual continuation or an earlier run", () => {
    expect(continuesRun(runs, RunId.make("d"), RunId.make("a"))).toBe(false);
    expect(continuesRun(runs, RunId.make("a"), RunId.make("b"))).toBe(false);
  });
});

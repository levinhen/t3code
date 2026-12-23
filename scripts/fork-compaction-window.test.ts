import { describe, expect, it } from "vite-plus/test";

import {
  type Call,
  parseTranscript,
  profileModel,
  suggestWindow,
} from "./fork-compaction-window.ts";

const usage = (read: number, write: number, output: number) => ({
  input_tokens: 0,
  cache_read_input_tokens: read,
  cache_creation_input_tokens: write,
  cache_creation: { ephemeral_1h_input_tokens: write },
  output_tokens: output,
});

const assistant = (
  id: string,
  counts: ReturnType<typeof usage>,
  content: ReadonlyArray<object> = [],
  extra: object = {},
) =>
  JSON.stringify({
    type: "assistant",
    timestamp: "2026-12-23T10:00:00.000Z",
    requestId: `req-${id}`,
    message: { id, model: "claude-opus-5-6[1m]", content, usage: counts },
    ...extra,
  });

const call = (index: number, context: number, extra: Partial<Call> = {}): Call => ({
  key: `call-${index}`,
  model: "claude-opus-5-6",
  at: index,
  context,
  cacheRead: context,
  cacheWrite: 0,
  longCacheWrite: 0,
  output: 0,
  reads: [],
  compaction: null,
  ...extra,
});

describe("parseTranscript", () => {
  it("joins a call's content blocks and marks the call after a compaction", () => {
    const calls = parseTranscript([
      assistant("a", usage(1000, 500, 3), [
        { type: "tool_use", name: "Read", input: { file_path: "/repo/apps/web/src/App.tsx" } },
      ]),
      assistant("a", usage(1000, 500, 90), [
        { type: "tool_use", name: "Bash", input: { command: "sed -n 1,9p web/src/App.tsx" } },
      ]),
      assistant("side", usage(9, 9, 9), [], { isSidechain: true }),
      '{"type":"system","subtype":"compact_boundary","compactMetadata":{"durationMs":50000}}',
      JSON.stringify({
        type: "user",
        isCompactSummary: true,
        message: { content: "abcd".repeat(9) },
      }),
      "not json",
      assistant("b", usage(200, 100, 5)),
    ]);

    expect(calls).toMatchObject([
      {
        model: "claude-opus-5-6",
        context: 1500,
        output: 90,
        reads: ["web/src/App.tsx", "web/src/App.tsx"],
        compaction: null,
      },
      { context: 300, compaction: { durationMs: 50000, summaryTokens: 9 } },
    ]);
  });
});

describe("profileModel", () => {
  it("counts only the reading a compaction added", () => {
    const before = Array.from({ length: 20 }, (_, index) =>
      call(index, 100_000 + index * 1000, { reads: [`file-${index}.ts`] }),
    );
    const after = Array.from({ length: 15 }, (_, index) =>
      call(20 + index, 50_000 + index * 1000, {
        reads: index < 3 ? [`file-${index}.ts`] : [],
        compaction: index === 0 ? { durationMs: 1000, summaryTokens: 4000 } : null,
      }),
    );

    expect(profileModel([[...before, ...after]])).toMatchObject({
      calls: 35,
      compactions: 1,
      growth: 1000,
      contextAfterCompaction: 50_000,
      redoneCalls: 3,
      expiredShare: 0,
    });
  });
});

describe("suggestWindow", () => {
  const rate = {
    output_cost_per_token: 20e-6,
    cache_read_input_token_cost: 0.2e-6,
    cache_creation_input_token_cost: 5e-6,
    cache_creation_input_token_cost_above_1hr: 8e-6,
  };

  // Over a long session the cost per call is lowest at after + sqrt(2 * compaction cost * growth / read price).
  it.each([2_000, 7_000])("finds the cheapest window when a call adds %i tokens", (growth) => {
    const sessions = [
      Array.from({ length: 5_000 }, (_, index) => call(index, 60_000 + index * growth)),
    ];
    const profile = {
      ...profileModel(sessions),
      contextAfterCompaction: 60_000,
      cachedAfterCompaction: 20_000,
      summaryTokens: 5_000,
      longCacheShare: 1,
    };
    const rewrite = 5_000 * 20e-6 + 40_000 * 8e-6 + 20_000 * 0.2e-6;
    let threshold = 200_000;
    for (let round = 0; round < 50; round += 1) {
      const compactionCost = rewrite + threshold * 0.2e-6;
      threshold = 60_000 + Math.sqrt((2 * compactionCost * growth) / 0.2e-6);
    }

    const { cheapest, from, to, currentExtra } = suggestWindow(
      sessions,
      profile,
      rate,
      1_000_000,
      0,
    );

    expect(Math.abs(cheapest - (threshold + 33_000))).toBeLessThanOrEqual(20_000);
    expect(from).toBeLessThan(cheapest);
    expect(to).toBeGreaterThan(cheapest);
    expect(currentExtra).toBeGreaterThan(0.05);
  });
});

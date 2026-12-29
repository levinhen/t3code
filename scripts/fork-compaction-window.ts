#!/usr/bin/env node
// Suggests an "Auto-compact after" value for each Claude model by replaying this machine's own
// sessions at every setting. A small window compacts often and a large one rereads a long context
// on every call, so the cost has a lowest point that depends on how the model works.
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { DEFAULT_AUTO_COMPACT_WINDOW } from "@t3tools/contracts/settings";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";

/** Claude Code compacts this far short of the window it is given (ClaudeAdapter has the source). */
const COMPACT_RESERVE_TOKENS = 33_000;
const MIN_WINDOW = 100_000;
const MAX_WINDOW = 1_000_000;
const WINDOW_STEP = 10_000;
/** Settings this close to the cheapest one count as equally good. */
const FLAT_SHARE = 0.02;
const MIN_COMPACTIONS = 20;
/** Calls compared on each side of a compaction to see how much is read again. */
const REREAD_SPAN = 15;
const DAY_MS = 24 * 60 * 60 * 1000;

interface Compaction {
  readonly durationMs: number | null;
  readonly summaryTokens: number;
}

export interface Call {
  readonly key: string;
  readonly model: string;
  readonly at: number;
  readonly context: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly longCacheWrite: number;
  readonly output: number;
  /** Files the call read. */
  readonly reads: ReadonlyArray<string>;
  /** The compaction right before this call. */
  readonly compaction: Compaction | null;
}

const TokenCount = Schema.optional(Schema.NullOr(Schema.Number));
const Block = Schema.Struct({
  type: Schema.String,
  name: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  input: Schema.optional(Schema.Unknown),
});
const Content = Schema.optional(Schema.Union([Schema.String, Schema.Array(Block)]));
const TranscriptLine = Schema.Struct({
  type: Schema.String,
  subtype: Schema.optional(Schema.String),
  timestamp: Schema.optional(Schema.String),
  requestId: Schema.optional(Schema.String),
  isSidechain: Schema.optional(Schema.Boolean),
  isCompactSummary: Schema.optional(Schema.Boolean),
  compactMetadata: Schema.optional(
    Schema.Struct({ durationMs: Schema.optional(Schema.NullOr(Schema.Number)) }),
  ),
  message: Schema.optional(
    Schema.Struct({
      id: Schema.optional(Schema.String),
      model: Schema.optional(Schema.String),
      content: Content,
      usage: Schema.optional(
        Schema.Struct({
          input_tokens: TokenCount,
          output_tokens: TokenCount,
          cache_read_input_tokens: TokenCount,
          cache_creation_input_tokens: TokenCount,
          cache_creation: Schema.optional(
            Schema.NullOr(Schema.Struct({ ephemeral_1h_input_tokens: TokenCount })),
          ),
        }),
      ),
    }),
  ),
});
const decodeLine = Schema.decodeUnknownOption(Schema.fromJsonString(TranscriptLine));
const decodeToolInput = Schema.decodeUnknownOption(
  Schema.Struct({
    file_path: Schema.optional(Schema.String),
    command: Schema.optional(Schema.String),
  }),
);

const FILE_READING_COMMAND = /(?:^|[|;&(\s])(?:cat|sed -n|head|tail|nl|less)\s/u;
const FILE_PATH = /(?:[\w@.~+-]*\/)+[\w@.+-]+\.\w{1,6}\b/gu;

// The same file is named absolutely by one tool and relatively by the next.
const shortPath = (path: string) => path.split("/").slice(-3).join("/");

const readsOf = (content: typeof Content.Type): ReadonlyArray<string> =>
  typeof content === "string"
    ? []
    : (content ?? []).flatMap((block) => {
        if (block.type !== "tool_use") return [];
        const input = Option.getOrUndefined(decodeToolInput(block.input));
        if (block.name === "Read" && input?.file_path) return [shortPath(input.file_path)];
        const command = block.name === "Bash" ? (input?.command ?? "") : "";
        return FILE_READING_COMMAND.test(command)
          ? (command.match(FILE_PATH) ?? []).map(shortPath)
          : [];
      });

/** About four characters a token, or one for Chinese and Japanese. */
const estimateTokens = (content: typeof Content.Type) => {
  const text =
    typeof content === "string"
      ? content
      : (content ?? []).map((block) => block.text ?? "").join("");
  const wide = text.match(/[\u2e80-\uffff]/gu)?.length ?? 0;
  return wide + (text.length - wide) / 4;
};

/** The main agent's model calls in one Claude Code transcript, in order. */
export const parseTranscript = (lines: Iterable<string>): ReadonlyArray<Call> => {
  const calls = new Map<string, Call>();
  let compacted: { durationMs: number | null; summaryTokens: number } | undefined;
  for (const text of lines) {
    const line = Option.getOrUndefined(decodeLine(text));
    if (line === undefined || line.isSidechain) continue;
    const { message } = line;
    if (line.subtype === "compact_boundary") {
      compacted = { durationMs: line.compactMetadata?.durationMs ?? null, summaryTokens: 0 };
    } else if (line.isCompactSummary && compacted) {
      compacted.summaryTokens = estimateTokens(message?.content);
    }
    const usage = message?.usage;
    if (line.type !== "assistant" || !usage || !message.id || !message.model) continue;
    if (message.model === "<synthetic>") continue;
    const key = `${message.id}:${line.requestId ?? ""}`;
    // Claude Code writes one line per content block, and only the last has the final output count.
    const held = calls.get(key);
    const cacheRead = usage.cache_read_input_tokens ?? 0;
    const cacheWrite = usage.cache_creation_input_tokens ?? 0;
    calls.set(key, {
      key,
      model: message.model.replace(/\[.*\]$/u, ""),
      at: held?.at ?? Date.parse(line.timestamp ?? ""),
      context: (usage.input_tokens ?? 0) + cacheRead + cacheWrite,
      cacheRead,
      cacheWrite,
      longCacheWrite: usage.cache_creation?.ephemeral_1h_input_tokens ?? 0,
      output: Math.max(held?.output ?? 0, usage.output_tokens ?? 0),
      reads: [...(held?.reads ?? []), ...readsOf(message.content)],
      compaction: held ? held.compaction : (compacted ?? null),
    });
    compacted = undefined;
  }
  return [...calls.values()];
};

const Rate = Schema.Struct({
  max_input_tokens: Schema.optional(Schema.Number),
  output_cost_per_token: Schema.Number,
  cache_read_input_token_cost: Schema.Number,
  cache_creation_input_token_cost: Schema.Number,
  cache_creation_input_token_cost_above_1hr: Schema.optional(Schema.Number),
});
type Rate = typeof Rate.Type;

const mean = (values: ReadonlyArray<number>) =>
  values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
const median = (values: ReadonlyArray<number>) =>
  values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

/** Calls that read a file the session had already read. */
const countRereads = (session: ReadonlyArray<Call>, from: number, to: number) => {
  const seen = new Set(session.slice(0, from).flatMap((call) => call.reads));
  let count = 0;
  for (const call of session.slice(from, to)) {
    if (call.reads.some((path) => seen.has(path))) count += 1;
    for (const path of call.reads) seen.add(path);
  }
  return count;
};

interface ModelProfile {
  readonly calls: number;
  readonly compactions: number;
  /** Tokens a call adds to the context, on average. */
  readonly growth: number;
  readonly output: number;
  readonly contextAfterCompaction: number;
  readonly cachedAfterCompaction: number;
  readonly summaryTokens: number;
  readonly compactionMs: number;
  /** Extra calls after a compaction that read a file again. */
  readonly redoneCalls: number;
  /** Share of calls that found the cache expired and wrote the whole context again. */
  readonly expiredShare: number;
  readonly longCacheShare: number;
}

export const profileModel = (sessions: ReadonlyArray<ReadonlyArray<Call>>): ModelProfile => {
  const calls = sessions.flat();
  const compacted = calls.filter((call) => call.compaction !== null);
  const growth: number[] = [];
  const redone: number[] = [];
  let expired = 0;
  for (const session of sessions) {
    session.forEach((call, index) => {
      const previous = session[index - 1];
      if (previous === undefined) return;
      if (call.compaction === null) {
        growth.push(Math.max(0, call.context - previous.context));
        if (previous.context > 20_000 && call.cacheRead < previous.context / 2) expired += 1;
        return;
      }
      const [from, to] = [index - REREAD_SPAN, index + REREAD_SPAN];
      const near = session.slice(Math.max(0, from), to);
      if (from < 0 || to > session.length || near.filter((c) => c.compaction).length > 1) return;
      redone.push(countRereads(session, index, to) - countRereads(session, from, index));
    });
  }
  const written = calls.reduce((sum, call) => sum + call.cacheWrite, 0);
  return {
    calls: calls.length,
    compactions: compacted.length,
    growth: mean(growth),
    output: mean(calls.map((call) => call.output)),
    contextAfterCompaction: median(compacted.map((call) => call.context)),
    cachedAfterCompaction: median(compacted.map((call) => call.cacheRead)),
    summaryTokens: median(compacted.map((call) => call.compaction!.summaryTokens)),
    compactionMs: median(compacted.flatMap((call) => call.compaction!.durationMs ?? [])),
    redoneCalls: Math.max(0, mean(redone)),
    expiredShare: expired / Math.max(1, calls.length),
    longCacheShare:
      calls.reduce((sum, call) => sum + call.longCacheWrite, 0) / Math.max(1, written),
  };
};

/** What the sessions would have cost had Claude compacted once the context passed `threshold`. */
const replayCost = (
  sessions: ReadonlyArray<ReadonlyArray<Call>>,
  profile: ModelProfile,
  rate: Rate,
  threshold: number,
  redoneCalls: number,
) => {
  const read = rate.cache_read_input_token_cost;
  const shortWrite = rate.cache_creation_input_token_cost;
  const longWrite = rate.cache_creation_input_token_cost_above_1hr ?? shortWrite;
  const write = shortWrite + (longWrite - shortWrite) * profile.longCacheShare;
  const carry = read + (write - read) * profile.expiredShare;
  const callCost = (context: number, growth: number, output: number) =>
    context * carry + growth * write + output * rate.output_cost_per_token;
  const after = profile.contextAfterCompaction;
  const cached = Math.min(after, profile.cachedAfterCompaction);

  let cost = 0;
  let compactions = 0;
  for (const session of sessions) {
    let context = 0;
    session.forEach((call, index) => {
      const previous = session[index - 1];
      if (previous === undefined) {
        cost += callCost(call.cacheRead, call.context - call.cacheRead, call.output);
        context = call.context;
        return;
      }
      const growth =
        call.compaction === null ? Math.max(0, call.context - previous.context) : profile.growth;
      if (context + growth > threshold && context > after) {
        compactions += 1;
        cost += callCost(context, 0, profile.summaryTokens) + callCost(cached, after - cached, 0);
        cost +=
          redoneCalls *
          callCost(after + (redoneCalls * profile.growth) / 2, profile.growth, profile.output);
        context = after + redoneCalls * profile.growth;
      }
      cost += callCost(context, growth, call.output);
      context += growth;
    });
  }
  return { cost, compactions };
};

interface Suggestion {
  readonly cheapest: number;
  /** The settings that cost about the same as the cheapest. */
  readonly from: number;
  readonly to: number;
  /** How much more the current setting costs than the cheapest, as a share. */
  readonly currentExtra: number;
}

export const suggestWindow = (
  sessions: ReadonlyArray<ReadonlyArray<Call>>,
  profile: ModelProfile,
  rate: Rate,
  current: number,
  redoneCalls: number,
): Suggestion => {
  const limit = Math.min(MAX_WINDOW, rate.max_input_tokens ?? MAX_WINDOW);
  const costAt = (window: number) =>
    replayCost(sessions, profile, rate, window - COMPACT_RESERVE_TOKENS, redoneCalls).cost;
  const costs = new Map<number, number>();
  for (let window = MIN_WINDOW; window <= limit; window += WINDOW_STEP) {
    costs.set(window, costAt(window));
  }
  const [cheapest, lowest] = [...costs].reduce((best, next) => (next[1] < best[1] ? next : best));
  const flat = (window: number) => (costs.get(window) ?? Infinity) <= lowest * (1 + FLAT_SHARE);
  let [from, to] = [cheapest, cheapest];
  while (flat(from - WINDOW_STEP)) from -= WINDOW_STEP;
  while (flat(to + WINDOW_STEP)) to += WINDOW_STEP;
  return { cheapest, from, to, currentExtra: costAt(Math.min(current, limit)) / lowest - 1 };
};

/** Splits sessions where the model changed, so each model is judged by its own calls. */
const sessionsByModel = (sessions: ReadonlyArray<ReadonlyArray<Call>>) => {
  const models = new Map<string, Call[][]>();
  for (const session of sessions) {
    let open: Call[] = [];
    for (const call of session) {
      if (open[0]?.model !== call.model) {
        open = [];
        const known = models.get(call.model);
        if (known) known.push(open);
        else models.set(call.model, [open]);
      }
      open.push(call);
    }
  }
  return models;
};

const NEWLINE = 10;
const RELEVANT = ['"usage"', '"compact_boundary"', '"isCompactSummary":true'];

/** Decodes only the lines that can matter: transcripts are gigabytes of tool output. */
const relevantLines = function* (bytes: Uint8Array) {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let start = 0;
  while (start < buffer.length) {
    const found = buffer.indexOf(NEWLINE, start);
    const end = found === -1 ? buffer.length : found;
    const line = buffer.subarray(start, end);
    if (RELEVANT.some((marker) => line.includes(marker))) yield line.toString("utf8");
    start = end + 1;
  }
};

const readSessions = Effect.fn("readSessions")(function* (directory: string, since: number) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const names = (yield* fs.readDirectory(directory, { recursive: true })).filter(
    (name) => name.endsWith(".jsonl") && !name.split(path.sep).includes("subagents"),
  );
  // A resumed or forked session starts with a copy of the earlier one's calls.
  const seen = new Set<string>();
  const sessions: Array<ReadonlyArray<Call>> = [];
  for (const name of names) {
    const file = path.join(directory, name);
    const modifiedAt = Option.getOrUndefined((yield* fs.stat(file)).mtime)?.getTime() ?? 0;
    if (modifiedAt < since) continue;
    const calls = parseTranscript(relevantLines(yield* fs.readFile(file))).filter(
      (call) => call.at >= since && !seen.has(call.key),
    );
    for (const call of calls) seen.add(call.key);
    if (calls.length > 0) sessions.push(calls);
  }
  return sessions;
});

const decodeRates = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ document: Schema.Record(Schema.String, Schema.Unknown) })),
);
const decodeRate = Schema.decodeUnknownOption(Rate);
const decodeSettings = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ autoCompactWindow: Schema.optional(Schema.String) })),
);

const thousands = (tokens: number) => `${Math.round(tokens / 1000)}k`;
const percent = (share: number) => `${(share * 100).toFixed(1)}%`;

const command = Command.make(
  "fork-compaction-window",
  {
    days: Flag.Int("days").pipe(
      Flag.withDescription("How many days of sessions to read."),
      Flag.withDefault(30),
    ),
    window: Flag.Int("window").pipe(
      Flag.withDescription("Compare against this setting instead of the saved one."),
      Flag.optional,
    ),
  },
  Effect.fn("forkCompactionWindow")(function* ({ days, window }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* Config.String("HOME");
    const state = path.join(home, ".t3/userdata");
    const saved = yield* fs
      .readFileString(path.join(state, "settings.json"))
      .pipe(Effect.flatMap(decodeSettings));
    const current = Option.getOrElse(window, () =>
      Number(saved.autoCompactWindow ?? DEFAULT_AUTO_COMPACT_WINDOW),
    );
    const { document } = yield* fs
      .readFileString(path.join(state, "usage-model-rates.json"))
      .pipe(Effect.flatMap(decodeRates));
    const since = (yield* Clock.currentTimeMillis) - days * DAY_MS;
    const models = sessionsByModel(yield* readSessions(path.join(home, ".claude/projects"), since));

    const reports = [...models]
      .map(([model, sessions]) => {
        const profile = profileModel(sessions);
        const rate = Option.getOrNull(decodeRate(document[model]));
        const enough = profile.compactions >= MIN_COMPACTIONS && rate !== null;
        return {
          model,
          priced: rate !== null,
          profile,
          suggestion: enough
            ? suggestWindow(sessions, profile, rate, current, profile.redoneCalls)
            : null,
        };
      })
      .toSorted((a, b) => b.profile.calls - a.profile.calls);

    yield* Console.log(`Auto-compact after: ${thousands(current)} now, last ${days} days\n`);
    for (const { model, priced, profile, suggestion } of reports) {
      yield* Console.log(
        [
          `${model}  (${profile.calls} calls, ${profile.compactions} compactions)`,
          suggestion === null
            ? `  no suggestion: ${priced ? `needs ${MIN_COMPACTIONS} compactions` : "no known price"}`
            : `  suggested ${thousands(suggestion.from)}-${thousands(suggestion.to)}, cheapest ${thousands(suggestion.cheapest)}; now ${percent(suggestion.currentExtra)} above the cheapest`,
          ...(profile.compactions === 0
            ? []
            : [
                `  +${(profile.growth / 1000).toFixed(1)}k context a call, ${thousands(profile.contextAfterCompaction)} left after compacting, ${(profile.summaryTokens / 1000).toFixed(1)}k summary, ${Math.round(profile.compactionMs / 1000)}s, ${profile.redoneCalls.toFixed(1)} calls reading files again`,
              ]),
          "",
        ].join("\n"),
      );
    }
  }),
).pipe(Command.withDescription("Suggest an Auto-compact after value for each Claude model."));

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}

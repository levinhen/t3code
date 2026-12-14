import * as Predicate from "effect/Predicate";

import { scrubFeedback } from "./scrubFeedback.ts";

export const MAX_FAILURES_CHARS = 3_000;

export interface ToolFailure {
  readonly threadId: string;
  readonly toolName: string;
  readonly provider: string;
  readonly output: string | null;
}

const errorText = (output: string) => {
  // Claude wraps text in content, Codex uses text blocks or error, and agy sends plain text.
  if (!output.startsWith("{") && !output.startsWith("[")) return output;
  let value: unknown;
  try {
    value = JSON.parse(output);
  } catch {
    return output;
  }
  const block: unknown = Array.isArray(value)
    ? value.find((item: unknown) => Predicate.isObject(item) && item.type === "text")
    : value;
  if (!Predicate.isObject(block)) return "";
  const text = block.content ?? block.error ?? block.text;
  return typeof text === "string" ? text : "";
};

const signature = ({ output, threadId }: ToolFailure) => {
  const first = errorText(output?.trim() ?? "")
    .trim()
    .split(/[\r\n]/u, 1)[0];
  if (!first) return "(no error text)";
  return scrubFeedback(first, [threadId])
    .replaceAll(/"(?:[^"\\]|\\.)*(?:"|$)|(?<!\w)'(?:[^'\\]|\\.)*(?:'|$)|`[^`]*(?:`|$)/gu, "…")
    .replaceAll(
      /\b(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|[a-f0-9]{12,}|(?:mcp|thread|run|task|tab):[\w:-]+)\b/giu,
      "[redacted]",
    )
    .replaceAll(/\d+(?:\.\d+)?/gu, "#")
    .replaceAll(/\s+/gu, " ")
    .slice(0, 120);
};

export const summarizeToolFailures = (since: string, failures: ReadonlyArray<ToolFailure>) => {
  if (failures.length === 0) return "";
  const groups = new Map<
    string,
    { tool: string; provider: string; error: string; calls: number; threads: Set<string> }
  >();
  for (const failure of failures) {
    const tool = failure.toolName.replace(/^(?:mcp__t3-code__|t3-code\.)/u, "");
    const provider = failure.provider;
    const error = signature(failure);
    const key = JSON.stringify([tool, provider, error]);
    const group = groups.get(key) ?? {
      tool,
      provider,
      error,
      calls: 0,
      threads: new Set<string>(),
    };
    group.calls++;
    group.threads.add(failure.threadId);
    groups.set(key, group);
  }
  const top = [...groups.values()]
    .sort((a, b) => b.calls - a.calls || b.threads.size - a.threads.size)
    .slice(0, 20);
  let summary = [
    `Server counts since ${since}: ${failures.length} failed T3 tool calls. Agents often skip reporting these, especially invalid parameters. Check recurring argument errors across threads even without a report.`,
    "Top groups as [calls, distinct threads, tool, provider, normalized first error line]:",
    "```jsonl",
  ].join("\n");
  const end = "\n```";
  for (const { calls, threads, tool, provider, error } of top) {
    const line = JSON.stringify([calls, threads.size, tool, provider, error]);
    if (summary.length + 1 + line.length + end.length > MAX_FAILURES_CHARS) break;
    summary += `\n${line}`;
  }
  return summary + end;
};

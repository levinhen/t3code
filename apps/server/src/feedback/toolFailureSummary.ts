import * as Predicate from "effect/Predicate";

import { scrubFeedback } from "@t3tools/shared/telemetryScrub";

export const MAX_FAILURES_CHARS = 3_000;

export interface ToolFailure {
  readonly threadId: string;
  readonly toolName: string;
  readonly provider: string;
  readonly output: string | null;
  readonly exitCode?: number | null;
  readonly help?: number | null;
}

const errorText = (value: unknown, depth = 0): string => {
  if (depth > 6) return "";
  if (typeof value === "string") {
    const text = value.trim();
    if (!text.startsWith("{") && !text.startsWith("[")) return text;
    try {
      return errorText(JSON.parse(text), depth + 1);
    } catch {
      return text;
    }
  }
  if (Array.isArray(value)) {
    return errorText(
      value.find((item: unknown) => Predicate.isObject(item) && item.type === "text"),
      depth + 1,
    );
  }
  if (!Predicate.isObject(value)) return "";
  const code =
    typeof value.code === "string" || typeof value.code === "number" ? String(value.code) : "";
  const message = errorText(value.message ?? value.error ?? value.text ?? value.content, depth + 1);
  return [code, message].filter(Boolean).join(": ");
};

// A completed MCP response can carry a nonzero host exit. Never include host output in the prompt.
const exitCategory = ({ output, exitCode, help }: ToolFailure) => {
  const text = output?.trim() ?? "";
  if (help) return "help requested";
  if (exitCode === 124 || /timed? ?out|超时/iu.test(text)) return "timeout";
  if (exitCode === 2 || /unknown argument|unrecognized arguments|参数|ParseInt/iu.test(text))
    return "arguments or rejection";
  if (/^usage:|^用法[：:]/iu.test(text)) return "usage";
  if (/^(no (results|matches|records)|没有匹配|未找到|无结果)/iu.test(text)) return "empty result";
  if (/HTTP [45][0-9]{2}|ECONN|ENOTFOUND|宿主侧工具不可用/iu.test(text))
    return "service or connection";
  return "other";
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
  let failed = 0;
  const exits = new Map<string, number>();
  const groups = new Map<
    string,
    {
      tool: string;
      providers: Map<string, number>;
      error: string;
      calls: number;
      threads: Set<string>;
    }
  >();
  for (const failure of failures) {
    const tool = failure.toolName.replace(/^(?:mcp__t3-code__|t3-code\.)/u, "");
    if (failure.exitCode != null) {
      if (failure.exitCode !== 0) {
        const category = exitCategory(failure);
        exits.set(category, (exits.get(category) ?? 0) + 1);
      }
      continue;
    }
    failed++;
    const provider = failure.provider;
    const error = signature(failure);
    const key = JSON.stringify([tool, error]);
    const group = groups.get(key) ?? {
      tool,
      providers: new Map<string, number>(),
      error,
      calls: 0,
      threads: new Set<string>(),
    };
    group.calls++;
    group.providers.set(provider, (group.providers.get(provider) ?? 0) + 1);
    group.threads.add(failure.threadId);
    groups.set(key, group);
  }
  const top = [...groups.values()]
    .sort((a, b) => b.calls - a.calls || b.threads.size - a.threads.size)
    .slice(0, 20);
  let summary = [
    `Server counts since ${since}: ${failed} failed T3 tool calls. Agents often skip reporting these, especially invalid parameters. Check recurring argument errors across threads even without a report.`,
    ...(exits.size
      ? [
          `Separately, ${[...exits.values()].reduce((sum, n) => sum + n, 0)} nonzero shared tool exits in completed calls (estimated categories, not all failures): ${JSON.stringify(Object.fromEntries(exits))}`,
        ]
      : []),
    "Top groups as [calls, distinct threads, tool, providers, normalized first error line]:",
    "```jsonl",
  ].join("\n");
  const end = "\n```";
  for (const { calls, threads, tool, providers, error } of top) {
    const provider = [...providers]
      .sort((a, b) => b[1] - a[1])
      .map(([name, count]) => (providers.size === 1 ? name : `${name} (${count})`))
      .join(", ");
    const line = JSON.stringify([calls, threads.size, tool, provider, error]);
    if (summary.length + 1 + line.length + end.length > MAX_FAILURES_CHARS) break;
    summary += `\n${line}`;
  }
  return summary + end;
};

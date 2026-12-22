import { parseMcpToolCallArguments } from "@t3tools/provider-core/server/mcpSession";
import * as Predicate from "effect/Predicate";

type Arguments = Readonly<Record<string, unknown>>;

/** The one target whose arguments are regrouped: it only reads. `t3_shared_action` must never be. */
const SHARED_QUERY = "t3_shared_query";

/**
 * Antigravity models put a shared query's `operation` beside `tool_call`'s own `arguments`, often
 * without the tool's name. That runs as the read-only query, whose bridge refuses operations that
 * write; `t3_shared_action` is only ever reached by its exact name.
 */
export function namedToolCall(record: Arguments | undefined): Arguments | undefined {
  if (typeof record?.operation !== "string" || record.operation.trim() === "") return record;
  const { name, ...query } = record;
  const target = typeof name === "string" ? name.trim() : (name ?? "");
  if (target !== "" && target !== SHARED_QUERY) return record;
  const args = parseMcpToolCallArguments(query.arguments);
  if (target === SHARED_QUERY && args !== undefined && "operation" in args) return record;
  return {
    name: SHARED_QUERY,
    arguments: "arguments" in query && args !== undefined ? { ...query, arguments: args } : query,
  };
}

/**
 * Undoes what Antigravity models add to the proxied arguments, where the target's strict argument
 * check would reject the call. Any other unknown argument stays and still gets that error.
 */
export function normalizeToolCallArguments(
  name: string,
  args: Arguments,
  inputSchema: unknown,
): Record<string, unknown> {
  const properties = Predicate.isObject(inputSchema)
    ? (inputSchema as { readonly properties?: unknown }).properties
    : undefined;
  const declares = (key: string) =>
    Predicate.isObject(properties) && Object.hasOwn(properties, key);
  const entries = Object.entries(args).filter(
    ([key, value]) =>
      declares(key) ||
      // agy requires a display-only `toolSummary` on every MCP call, and models copy it in here.
      (key !== "toolSummary" && !(key === "name" && value === name)),
  );
  const undeclared = entries.filter(([key]) => !declares(key));
  if (name !== SHARED_QUERY || Object.hasOwn(args, "arguments") || undeclared.length === 0) {
    return Object.fromEntries(entries);
  }
  return {
    ...Object.fromEntries(entries.filter(([key]) => declares(key))),
    arguments: Object.fromEntries(undeclared),
  };
}

export interface SharedLocalToolCall {
  readonly tool: "tools" | "query" | "action";
  /** The operation (with its remote server/tool), or the catalog search. */
  readonly detail?: string;
}

// Codex/agy "t3-code.x", Claude "mcp__t3-code__x", older agy "Run mcp_t3-code_x", or bare.
const SHARED_TOOL_NAME =
  /^(?:.*\bmcp_{1,2})?(?:t3[-_]?code(?:[-_]direct)?(?:__|[-._:/]))?t3_shared_(tools|query|action)$/i;
const IDENTIFIER = /^[\w.-]{1,64}$/u;
const MAX_SEARCH_LENGTH = 60;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function identifier(value: unknown): string | undefined {
  return typeof value === "string" && IDENTIFIER.test(value.trim()) ? value.trim() : undefined;
}

function operationDetail(input: Record<string, unknown> | undefined): string | undefined {
  const operation = identifier(input?.operation);
  if (operation === undefined) return undefined;
  const args = asRecord(input?.arguments);
  const target = [identifier(args?.server), identifier(args?.tool)].filter(Boolean).join("/");
  return target ? `${operation} · ${target}` : operation;
}

function searchDetail(input: Record<string, unknown> | undefined): string | undefined {
  const query = typeof input?.query === "string" ? input.query.trim().replace(/\s+/gu, " ") : "";
  if (!query) return undefined;
  return query.length > MAX_SEARCH_LENGTH ? `${query.slice(0, MAX_SEARCH_LENGTH - 1)}…` : query;
}

export function sharedLocalToolCall(
  toolName: string | null | undefined,
  input: unknown,
): SharedLocalToolCall | undefined {
  const tool = toolName ? SHARED_TOOL_NAME.exec(toolName.trim())?.[1]?.toLowerCase() : undefined;
  if (tool !== "tools" && tool !== "query" && tool !== "action") return undefined;
  const record = asRecord(input);
  const detail = tool === "tools" ? searchDetail(record) : operationDetail(record);
  return detail === undefined ? { tool } : { tool, detail };
}

/** English title for server-recorded items; clients translate through `sharedLocalToolsCopy`. */
export function sharedLocalToolTitle({ tool, detail }: SharedLocalToolCall): string {
  const name =
    tool === "tools" ? "Shared tool catalog" : tool === "query" ? "Shared query" : "Shared action";
  return detail === undefined ? name : `${name}: ${detail}`;
}

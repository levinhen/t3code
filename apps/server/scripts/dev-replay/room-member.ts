// @effect-diagnostics globalFetch:off
/**
 * The replay agent's "room" scenario: a scripted room member that answers deliveries through
 * T3's real room tools, so a room walkthrough runs plan → ask → reply → revise without a paid
 * model.
 */

export interface RoomPostArgs {
  readonly kind: "notify" | "request";
  /** Starts with the handles it wakes. */
  readonly text: string;
  readonly replyTo?: number;
}

export type RoomToolCall =
  | { readonly tool: "room_post"; readonly args: RoomPostArgs }
  | {
      readonly tool: "room_set_notice";
      readonly args: { readonly text: string; readonly expectedRevision: number };
    };

export interface RoomMemberAction {
  readonly thought: string;
  /** The room tools it calls, in order; the user reads `message`. */
  readonly calls: ReadonlyArray<RoomToolCall>;
  /** The final message, the member's reply to the user. */
  readonly message: string;
}

export interface T3McpServer {
  readonly endpoint: string;
  readonly authorization: string;
}

/**
 * What the member does for a delivery, read from its header. It answers a member's request with
 * room_post; for the user's first message it records the plan in the room notice and asks another
 * member to review; everything else, such as a revision after that review or a later message from
 * the user, it tells the user in its final message.
 */
export function roomMemberAction(prompt: string): RoomMemberAction | null {
  const header =
    /\[T3 Code room "[^"]*"\. You are @([a-z0-9-]+)\.([^\n]*)\n Members: ([^\n]*)\]/u.exec(prompt);
  if (header === null) return null;
  const [, self, wokenBy = "", roster = ""] = header;
  const others = [...roster.matchAll(/@([a-z0-9-]+) \(/gu)]
    .map((match) => match[1]!)
    .filter((handle) => handle !== self);
  const firstUserSeq = Number(/^#(\d+) user /mu.exec(prompt)?.[1] ?? Number.NaN);
  const noticeRevision = Number(/Room notice \(revision (\d+);/u.exec(prompt)?.[1] ?? 0);

  const request = /@([a-z0-9-]+)'s request #(\d+)/u.exec(wokenBy);
  if (request !== null) {
    return {
      thought: `@${request[1]} asked me to look at #${request[2]}.`,
      calls: [
        {
          tool: "room_post",
          args: {
            kind: "notify",
            replyTo: Number(request[2]),
            text: `Reviewed #${request[2]}: it reads well. One note: name the error case explicitly.`,
          },
        },
      ],
      message: `Reviewed @${request[1]}'s #${request[2]} and sent my note.`,
    };
  }
  const reply = /@([a-z0-9-]+)'s reply #(\d+) to your request #(\d+)/u.exec(wokenBy);
  if (reply !== null) {
    return {
      thought: `@${reply[1]} answered my request #${reply[3]}.`,
      calls: [],
      message: `Revised the draft after @${reply[1]}'s note in #${reply[2]}. It is ready.`,
    };
  }
  const fromUser = /the user's message #(\d+)/u.exec(wokenBy);
  if (fromUser === null) return null;
  const seq = Number(fromUser[1]);
  const reviewer = others[0];
  if (seq === firstUserSeq && reviewer !== undefined) {
    return {
      thought: `The user set the task in #${seq}; I'll draft it and ask @${reviewer} to review.`,
      calls: [
        {
          tool: "room_set_notice",
          args: {
            text: `Task from #${seq}. @${self} drafts; @${reviewer} reviews the draft.`,
            expectedRevision: noticeRevision,
          },
        },
        {
          tool: "room_post",
          args: {
            kind: "request",
            text: `@${reviewer} I drafted a first pass for #${seq}. Could you review it?`,
          },
        },
      ],
      message: `Drafted a first pass for #${seq} and asked @${reviewer} to review it.`,
    };
  }
  return {
    thought: `The user added #${seq}.`,
    calls: [],
    message: `Folded #${seq} into my draft.`,
  };
}

/** The T3 MCP server a session was given, from the stdio bridge entry's environment. */
export function t3McpServerOf(mcpServers: unknown): T3McpServer | undefined {
  if (!Array.isArray(mcpServers)) return undefined;
  for (const server of mcpServers as ReadonlyArray<{ name?: unknown; env?: unknown }>) {
    if (server.name !== "t3-code" || !Array.isArray(server.env)) continue;
    const env = new Map(
      (server.env as ReadonlyArray<{ name: string; value: string }>).map((entry) => [
        entry.name,
        entry.value,
      ]),
    );
    const endpoint = env.get("T3_ACP_MCP_ENDPOINT");
    const authorization = env.get("T3_ACP_MCP_AUTHORIZATION");
    if (endpoint !== undefined && authorization !== undefined) return { endpoint, authorization };
  }
  return undefined;
}

/** Calls one T3 MCP tool over streamable HTTP and returns its JSON-RPC result. */
export async function callT3Tool(
  server: T3McpServer,
  name: string,
  args: unknown,
): Promise<unknown> {
  let sessionId: string | null = null;
  let protocolVersion: string | null = null;
  const post = async (message: { id?: number; method: string; params?: unknown }) => {
    const response = await fetch(server.endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: server.authorization,
        ...(sessionId === null ? {} : { "mcp-session-id": sessionId }),
        ...(protocolVersion === null ? {} : { "mcp-protocol-version": protocolVersion }),
      },
      body: JSON.stringify({ jsonrpc: "2.0", ...message }),
    });
    sessionId = response.headers.get("mcp-session-id") ?? sessionId;
    const body = await response.text();
    if (!response.ok) throw new Error(`T3 MCP ${message.method} returned HTTP ${response.status}`);
    const payloads = body.trimStart().startsWith("{")
      ? [JSON.parse(body) as { id?: number; result?: unknown; error?: unknown }]
      : body
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map(
            (line) =>
              JSON.parse(line.slice(5)) as { id?: number; result?: unknown; error?: unknown },
          );
    const answer = payloads.find((payload) => payload.id === message.id);
    if (answer?.error !== undefined) throw new Error(JSON.stringify(answer.error));
    return answer?.result;
  };
  const initialized = (await post({
    id: 0,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "t3-dev-replay", version: "1" },
    },
  })) as { protocolVersion?: string } | undefined;
  protocolVersion = initialized?.protocolVersion ?? null;
  await post({ method: "notifications/initialized" });
  return post({ id: 1, method: "tools/call", params: { name, arguments: args } });
}

import { describe, expect, it } from "vite-plus/test";

import {
  type AcpHandoffShim,
  type AcpHandoffShimOptions,
  makeAcpHandoffShim,
} from "./handoffShim.ts";

const line = (message: Record<string, unknown>) => JSON.stringify({ jsonrpc: "2.0", ...message });
const parsed = (lines: ReadonlyArray<string>) => lines.map((text) => JSON.parse(text) as unknown);

const update = (text: string) =>
  line({
    method: "session/update",
    params: {
      sessionId: "s1",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
    },
  });

/** A connection whose server negotiated a session, switched its mode and started a turn. */
const runningTurn = (options?: AcpHandoffShimOptions) => {
  const shim = makeAcpHandoffShim(undefined, options);
  shim.fromClient(line({ id: 1, method: "initialize", params: { protocolVersion: 1 } }));
  shim.fromAgent(line({ id: 1, result: { protocolVersion: 1, agentCapabilities: {} } }));
  shim.fromClient(line({ id: 2, method: "session/new", params: { cwd: "/w", mcpServers: [] } }));
  shim.fromAgent(
    line({
      id: 2,
      result: { sessionId: "s1", modes: { currentModeId: "ask", availableModes: [] } },
    }),
  );
  shim.fromClient(
    line({ id: 3, method: "session/set_mode", params: { sessionId: "s1", modeId: "code" } }),
  );
  shim.fromAgent(line({ id: 3, result: {} }));
  shim.fromClient(
    line({ id: 4, method: "session/prompt", params: { sessionId: "s1", prompt: [] } }),
  );
  expect(shim.fromAgent(update("before")).toClient).toEqual([update("before")]);
  return shim;
};

const adopt = (shim: AcpHandoffShim, options?: AcpHandoffShimOptions) => {
  expect(shim.holdBlocker()).toBeUndefined();
  const next = makeAcpHandoffShim(JSON.parse(JSON.stringify(shim.snapshot())), options);
  expect(
    parsed(next.fromClient(line({ id: 1, method: "initialize", params: {} })).toClient),
  ).toEqual([{ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1, agentCapabilities: {} } }]);
  const resumed = next.fromClient(
    line({ id: 2, method: "session/resume", params: { sessionId: "s1" } }),
  );
  expect(resumed.toAgent).toEqual([]);
  expect(parsed(resumed.toClient)).toEqual([
    { jsonrpc: "2.0", id: 2, result: { modes: { currentModeId: "code", availableModes: [] } } },
  ]);
  return next;
};

describe("makeAcpHandoffShim", () => {
  it("lets a successor resume the session and join the turn the agent is still running", () => {
    const next = adopt(runningTurn());
    // Output of the running turn waits until the successor's continuation joins it.
    expect(next.fromAgent(update("after")).toClient).toEqual([]);
    expect(next.continueInFlightPrompt("s1")).toBe(true);
    const joined = next.fromClient(
      line({ id: 3, method: "session/prompt", params: { sessionId: "s1", prompt: [] } }),
    );
    expect(joined).toEqual({ toClient: [update("after")], toAgent: [] });
    expect(
      parsed(next.fromAgent(line({ id: 4, result: { stopReason: "end_turn" } })).toClient),
    ).toEqual([{ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } }]);
    // Later requests get ids the agent has not seen and answers keep the client's ids.
    const request = next.fromClient(
      line({ id: 4, method: "session/set_config_option", params: { sessionId: "s1" } }),
    );
    expect(parsed(request.toAgent)).toEqual([
      { jsonrpc: "2.0", id: 5, method: "session/set_config_option", params: { sessionId: "s1" } },
    ]);
    expect(parsed(next.fromAgent(line({ id: 5, result: {} })).toClient)).toEqual([
      { jsonrpc: "2.0", id: 4, result: {} },
    ]);
  });

  it("repeats the agent's commands to each successor, since the agent announces them once", () => {
    const shim = runningTurn();
    const commands = line({
      method: "session/update",
      params: {
        sessionId: "s1",
        update: {
          sessionUpdate: "available_commands_update",
          availableCommands: [{ name: "compact", description: "Compact the context" }],
        },
      },
    });
    expect(shim.fromAgent(commands).toClient).toEqual([commands]);
    const resumeFrom = (previous: AcpHandoffShim) => {
      const next = makeAcpHandoffShim(JSON.parse(JSON.stringify(previous.snapshot())));
      next.fromClient(line({ id: 1, method: "initialize", params: {} }));
      const resumed = next.fromClient(
        line({ id: 2, method: "session/resume", params: { sessionId: "s1" } }),
      );
      expect(resumed.toAgent).toEqual([]);
      expect(parsed(resumed.toClient)).toEqual([
        { jsonrpc: "2.0", id: 2, result: { modes: { currentModeId: "code", availableModes: [] } } },
        JSON.parse(commands),
      ]);
      return next;
    };
    resumeFrom(resumeFrom(shim));
  });

  it("answers the continuation at once when the turn ended during the swap", () => {
    const next = adopt(runningTurn());
    expect(next.fromAgent(update("last")).toClient).toEqual([]);
    expect(next.fromAgent(line({ id: 4, result: { stopReason: "end_turn" } }))).toEqual({
      toClient: [],
      toAgent: [],
    });
    expect(next.continueInFlightPrompt("s1")).toBe(true);
    const joined = next.fromClient(
      line({ id: 7, method: "session/prompt", params: { sessionId: "s1", prompt: [] } }),
    );
    expect(joined.toAgent).toEqual([]);
    expect(parsed(joined.toClient)).toEqual([
      JSON.parse(update("last")),
      { jsonrpc: "2.0", id: 7, result: { stopReason: "end_turn" } },
    ]);
  });

  it("ends the orphaned turn before any other prompt reaches the agent", () => {
    const next = adopt(runningTurn());
    const prompt = line({
      id: 3,
      method: "session/prompt",
      params: { sessionId: "s1", prompt: [] },
    });
    expect(parsed(next.fromClient(prompt).toAgent)).toEqual([
      { jsonrpc: "2.0", method: "session/cancel", params: { sessionId: "s1" } },
    ]);
    // The cancelled turn's own requests are declined for the client that will never see them.
    const permission = line({
      id: 90,
      method: "session/request_permission",
      params: { sessionId: "s1", options: [], toolCall: {} },
    });
    expect(parsed(next.fromAgent(permission).toAgent)).toEqual([
      { jsonrpc: "2.0", id: 90, result: { outcome: { outcome: "cancelled" } } },
    ]);
    expect(next.fromAgent(update("cancelled")).toClient).toEqual([]);
    const ended = next.fromAgent(line({ id: 4, result: { stopReason: "cancelled" } }));
    expect(ended.toClient).toEqual([]);
    expect(parsed(ended.toAgent)).toEqual([
      { jsonrpc: "2.0", id: 5, method: "session/prompt", params: { sessionId: "s1", prompt: [] } },
    ]);
    expect(
      parsed(next.fromAgent(line({ id: 5, result: { stopReason: "end_turn" } })).toClient),
    ).toEqual([{ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } }]);
  });

  it("holds a running turn only while nobody has to answer the agent", () => {
    const shim = runningTurn();
    shim.fromAgent(
      line({
        id: 9,
        method: "session/request_permission",
        params: { sessionId: "s1", options: [] },
      }),
    );
    expect(shim.holdBlocker()).toBe("agent-request-open");
    shim.fromClient(line({ id: 9, result: { outcome: { outcome: "cancelled" } } }));
    expect(shim.holdBlocker()).toBeUndefined();
    shim.fromAgent(line({ id: 4, result: { stopReason: "end_turn" } }));
    expect(shim.holdBlocker()).toBe("idle");
  });

  it("hands over an idle agent and answers its continuation without sending it on", () => {
    const shim = runningTurn({ handOffIdle: true });
    // The prompt ended, but the agent goes on running a command and will report it by itself.
    shim.fromAgent(line({ id: 4, result: { stopReason: "end_turn" } }));
    expect(makeAcpHandoffShim().holdBlocker()).toBe("starting");
    const next = adopt(shim, { handOffIdle: true });
    expect(next.fromAgent(update("command done")).toClient).toEqual([]);
    expect(next.continueInFlightPrompt("s1")).toBe(true);
    const joined = next.fromClient(
      line({ id: 3, method: "session/prompt", params: { sessionId: "s1", prompt: [] } }),
    );
    expect(joined.toAgent).toEqual([]);
    expect(parsed(joined.toClient)).toEqual([
      JSON.parse(update("command done")),
      { jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } },
    ]);
    expect(next.fromAgent(update("reply")).toClient).toEqual([update("reply")]);
    // The joined agent is still idle, so the next swap hands it over again.
    expect(next.holdBlocker()).toBeUndefined();
  });

  it("holds an idle agent only when its flavor reports work after the prompt", () => {
    const shim = runningTurn();
    shim.fromAgent(line({ id: 4, result: { stopReason: "end_turn" } }));
    expect(shim.holdBlocker()).toBe("idle");
  });

  it("passes an idle agent's output on before a prompt that is not the continuation", () => {
    const shim = runningTurn({ handOffIdle: true });
    shim.fromAgent(line({ id: 4, result: { stopReason: "end_turn" } }));
    const next = adopt(shim, { handOffIdle: true });
    expect(next.fromAgent(update("command done")).toClient).toEqual([]);
    const prompt = next.fromClient(
      line({ id: 3, method: "session/prompt", params: { sessionId: "s1", prompt: [] } }),
    );
    // No turn is running, so nothing is cancelled: the command keeps going.
    expect(prompt.toClient).toEqual([update("command done")]);
    expect(parsed(prompt.toAgent)).toEqual([
      { jsonrpc: "2.0", id: 5, method: "session/prompt", params: { sessionId: "s1", prompt: [] } },
    ]);
  });
});

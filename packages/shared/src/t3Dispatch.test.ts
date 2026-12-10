import { describe, expect, it } from "vite-plus/test";

import { t3DispatchItems, t3DispatchWaitsOnSub } from "./t3Dispatch.ts";

describe("t3Dispatch", () => {
  it("reads items from objects or JSON text and skips what is neither", () => {
    const sub = { kind: "sub", task: "Review" };
    expect(t3DispatchItems({ tasks: [sub, JSON.stringify(sub), 3, "not json"] })).toEqual([
      sub,
      sub,
    ]);
    expect(t3DispatchItems(JSON.stringify({ tasks: [sub] }))).toEqual([sub]);
    expect(t3DispatchItems({ tasks: "nope" })).toEqual([]);
    expect(t3DispatchItems(undefined)).toEqual([]);
  });

  it("blocks the turn only on a sub that waits", () => {
    expect(t3DispatchWaitsOnSub({ tasks: [{ kind: "sub", task: "x", mode: "wait" }] })).toBe(true);
    expect(t3DispatchWaitsOnSub({ tasks: [{ kind: "sub", task: "x", mode: "async" }] })).toBe(
      false,
    );
    expect(t3DispatchWaitsOnSub({ tasks: [{ kind: "main", title: "x", mode: "wait" }] })).toBe(
      false,
    );
  });
});

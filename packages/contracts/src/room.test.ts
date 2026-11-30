import * as Schema from "effect/Schema";
import { describe, expect, it } from "@effect/vitest";

import {
  RoomDeliveryId,
  RoomHandle,
  roomDeliveryIdOfMessage,
  roomDeliveryMessageId,
} from "./room.ts";

const isHandle = Schema.is(RoomHandle);

describe("RoomHandle", () => {
  it.each(["claude", "codex-2", "gpt5"])("accepts %s", (handle) => {
    expect(isHandle(handle)).toBe(true);
  });

  it.each(["all", "user", "Claude", "-codex", "has space", "a".repeat(25)])(
    "refuses %s",
    (handle) => {
      expect(isHandle(handle)).toBe(false);
    },
  );
});

it("finds the delivery behind a member thread's room message", () => {
  const id = RoomDeliveryId.make("d1");
  expect(roomDeliveryIdOfMessage(roomDeliveryMessageId(id))).toBe(id);
  expect(roomDeliveryIdOfMessage("message:mcp:x")).toBeNull();
});

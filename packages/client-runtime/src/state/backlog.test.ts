import { BacklogItemId, type BacklogItem } from "@t3tools/contracts/backlog";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { isBacklogReminderDue, newlyDueBacklogItems, splitDueBacklogItems } from "./backlog.ts";

const environmentId = EnvironmentId.make("environment-1");
const entry = (id: string, remindAt?: string | null) => {
  const item: BacklogItem = {
    id: BacklogItemId.make(id),
    text: id,
    projectId: ProjectId.make("project-1"),
    taskGroupId: null,
    sourceThreadId: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    ...(remindAt === undefined ? {} : { remindAt }),
  };
  return { environmentId, item };
};

const now = Date.parse("2026-12-21T12:00:00.000Z");

describe("splitDueBacklogItems", () => {
  it("lifts out items whose reminder has come, soonest due first, and keeps the rest in order", () => {
    const entries = [
      entry("plain"),
      entry("later", "2027-01-21T02:00:00.000Z"),
      entry("due-now", "2026-12-21T12:00:00.000Z"),
      entry("older-server", null),
      entry("due-earlier", "2026-12-20T08:00:00.000Z"),
    ];
    const { due, rest } = splitDueBacklogItems(entries, now);
    expect(due.map((each) => each.item.id)).toEqual(["due-earlier", "due-now"]);
    expect(rest.map((each) => each.item.id)).toEqual(["plain", "later", "older-server"]);
  });

  it("hands back the same list when nothing is due", () => {
    const entries = [entry("plain"), entry("later", "2027-01-21T02:00:00.000Z")];
    expect(splitDueBacklogItems(entries, now).rest).toBe(entries);
  });
});

describe("isBacklogReminderDue", () => {
  it("is due from the reminder minute on, and never without one", () => {
    expect(isBacklogReminderDue(entry("a", "2026-12-21T12:00:00.000Z").item, now)).toBe(true);
    expect(isBacklogReminderDue(entry("b", "2026-12-21T12:00:01.000Z").item, now)).toBe(false);
    expect(isBacklogReminderDue(entry("c").item, now)).toBe(false);
  });
});

describe("newlyDueBacklogItems", () => {
  it("announces a reminder only when its time comes while watched, once", () => {
    const before = Date.parse("2026-12-21T11:59:00.000Z");
    const first = newlyDueBacklogItems(
      new Map(),
      [entry("soon", "2026-12-21T12:00:00.000Z"), entry("missed", "2026-12-20T08:00:00.000Z")],
      before,
    );
    expect(first.due).toEqual([]);

    const tick = newlyDueBacklogItems(
      first.next,
      [entry("soon", "2026-12-21T12:00:00.000Z"), entry("missed", "2026-12-20T08:00:00.000Z")],
      now,
    );
    expect(tick.due.map((each) => each.item.id)).toEqual(["soon"]);
    expect(
      newlyDueBacklogItems(tick.next, [entry("soon", "2026-12-21T12:00:00.000Z")], now).due,
    ).toEqual([]);
  });

  it("starts over when the reminder moves", () => {
    const watched = newlyDueBacklogItems(
      new Map(),
      [entry("moved", "2026-12-21T12:30:00.000Z")],
      now,
    ).next;
    expect(
      newlyDueBacklogItems(watched, [entry("moved", "2026-12-21T12:30:00.000Z")], now + 1_800_000)
        .due,
    ).toHaveLength(1);
  });
});

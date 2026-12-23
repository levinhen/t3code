import { RunId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { deriveMessagesTimelineRows, liveWorkEntryLabel } from "./MessagesTimeline.logic";

describe("long active tool groups", () => {
  it.each([false, true])(
    "preserves chronological order and the latest activity, expanded=%s",
    (expanded) => {
      const runId = RunId.make("long-active-run");
      const createdAt = "2026-10-12T00:00:00Z";
      const timelineEntries = Array.from({ length: 1_000 }, (_, index) => ({
        id: `work-entry-${index}`,
        kind: "work" as const,
        createdAt,
        entry: {
          id: `work-${index}`,
          createdAt,
          runId,
          label: `Tool ${index}`,
          tone: index % 2 === 0 ? ("thinking" as const) : ("tool" as const),
          itemType: index % 2 === 0 ? ("reasoning" as const) : ("command_execution" as const),
          ...(index % 2 === 0 ? { detail: `Thought ${index}` } : {}),
          toolLifecycleStatus: index === 999 ? ("inProgress" as const) : ("completed" as const),
        },
      }));
      const rows = deriveMessagesTimelineRows({
        timelineEntries,
        isWorking: true,
        runningRunId: runId,
        activeTurnStartedAt: createdAt,
        turnDiffSummaries: [],
        supportsConversationRollback: false,
        expandedWorkGroupIds: new Set(expanded ? ["work-group:work-entry-0"] : []),
      });
      const live = rows.find((row) => row.kind === "work-live");
      expect(live).toBeDefined();
      expect(live?.entry.id).toBe("work-999");
      expect(live && liveWorkEntryLabel(live.entry, undefined, live.active)).toContain("999");
      expect(live?.thought?.id).toBe("work-998");
      expect(live?.groupedEntries.map(({ id }) => id)).toEqual(
        timelineEntries.map(({ entry }) => entry.id),
      );
      expect(live?.groupId).toBe("work-group:work-entry-0");
      const details = rows.filter((row) => row.kind === "work");
      expect(details).toHaveLength(expanded ? 1 : 0);
      if (expanded) {
        expect(details[0]?.groupedEntries).toEqual(live?.groupedEntries);
      }
    },
  );
});

it.each([
  { status: "inProgress", label: "Running vp test run src/a.test.ts" },
  { status: "completed", label: "Ran vp test run src/a.test.ts" },
] as const)("labels a $status command in an active turn as $label", ({ status, label }) => {
  const runId = RunId.make("active-run");
  const createdAt = "2026-10-12T00:00:00Z";
  const rows = deriveMessagesTimelineRows({
    timelineEntries: [
      {
        id: "command",
        kind: "work",
        createdAt,
        entry: {
          id: "command",
          createdAt,
          runId,
          label: "Command",
          tone: "tool",
          itemType: "command_execution",
          command: "bash -lc 'vp test run src/a.test.ts'",
          toolLifecycleStatus: status,
        },
      },
    ],
    isWorking: true,
    runningRunId: runId,
    activeTurnStartedAt: createdAt,
    turnDiffSummaries: [],
    supportsConversationRollback: false,
  });

  const row = rows.find((row) => row.kind === "work-live");
  expect(row?.active).toBe(true);
  expect(row && liveWorkEntryLabel(row.entry, undefined, row.active)).toBe(label);
});

it.each([
  { status: "failed", command: "git push origin main", label: "Failed git push origin main" },
  { status: "declined", command: "git push origin main", label: "Declined git push origin main" },
  { status: "stopped", command: "git push origin main", label: "Stopped git push origin main" },
  {
    status: "inProgress",
    command: "python3 - <<'EOF'\nprint(1)\nEOF",
    label: "Running python3 - <<'EOF' print(1) EOF",
  },
  {
    status: "inProgress",
    command: `echo ${"x".repeat(5_000)}`,
    label: `Running echo ${"x".repeat(195)}...`,
  },
] as const)("keeps a live $status command on one line", ({ status, command, label }) => {
  const entry = {
    id: "command",
    createdAt: "2026-10-12T00:00:00Z",
    label: "Command",
    tone: "tool",
    itemType: "command_execution",
    command,
    toolLifecycleStatus: status,
  } as const;
  expect(liveWorkEntryLabel(entry, undefined, true)).toBe(label);
});

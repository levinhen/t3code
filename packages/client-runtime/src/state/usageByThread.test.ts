import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { UsageProviderKind, UsageSummary, UsageThread } from "@t3tools/contracts/usage";
import { describe, expect, it } from "vite-plus/test";

import { projectThreadUsage } from "./usageByThread.ts";

const LAPTOP = EnvironmentId.make("laptop");
const SERVER = EnvironmentId.make("server");

function thread(
  id: string,
  tokens: Partial<Record<UsageProviderKind, number>>,
  options: { readonly parent?: string; readonly project?: string } = {},
): UsageThread {
  return {
    threadId: ThreadId.make(id),
    projectId: ProjectId.make(options.project ?? "app"),
    title: id,
    ...(options.parent === undefined ? {} : { parentThreadId: ThreadId.make(options.parent) }),
    usage: Object.entries(tokens).map(([provider, totalTokens]) => ({
      provider: provider as UsageProviderKind,
      totalTokens,
      costUsd: totalTokens / 10,
    })),
  };
}

const environment = (environmentId: EnvironmentId, threads: readonly UsageThread[] | null) => ({
  environmentId,
  label: environmentId,
  summary: (threads === null
    ? {}
    : {
        byThread: { threads, projects: [{ projectId: ProjectId.make("app"), title: "App" }] },
      }) as unknown as UsageSummary,
});

const shape = (usage: ReturnType<typeof projectThreadUsage>) => ({
  projects: usage?.projects.map((row) => [row.title, row.total.totalTokens]),
  threads: usage?.threads.map((row) => [
    row.title,
    row.own.totalTokens,
    row.total.totalTokens,
    row.children.map((child) => [child.title, child.own.totalTokens]),
  ]),
});

describe("projectThreadUsage", () => {
  it("counts every nested thread once, under the thread listed at the top", () => {
    const usage = projectThreadUsage(
      [
        environment(LAPTOP, [
          thread("quiet", {}),
          thread("child", { claude: 5 }, { parent: "quiet" }),
          thread("grandchild", { codex: 40 }, { parent: "child" }),
          thread("solo", { claude: 30 }, { project: "gone" }),
          thread("orphan", { claude: 1 }, { parent: "not-reported" }),
          thread("loop-a", { claude: 2 }, { parent: "loop-b" }),
          thread("loop-b", { claude: 3 }, { parent: "loop-a" }),
        ]),
      ],
      new Set(),
      "tokens",
    );
    expect(shape(usage)).toEqual({
      projects: [
        ["App", 51],
        [null, 30],
      ],
      threads: [
        [
          "quiet",
          0,
          45,
          [
            ["grandchild", 40],
            ["child", 5],
          ],
        ],
        ["solo", 30, 30, []],
        ["loop-b", 3, 3, []],
        ["loop-a", 2, 2, []],
        ["orphan", 1, 1, []],
      ],
    });
    expect(usage?.threads[0]?.providers).toEqual(["codex", "claude"]);
    expect(usage?.total.totalTokens).toBe(81);
  });

  it("leaves hidden providers out and counts a thread two servers share once", () => {
    const shared = thread("shared", { claude: 10, codex: 7 });
    const environments = [
      environment(LAPTOP, [shared, thread("codex-only", { codex: 9 })]),
      environment(SERVER, [shared, thread("remote", { claude: 4 })]),
    ];
    const usage = projectThreadUsage(environments, new Set(["codex"]), "cost");
    expect(shape(usage).threads).toEqual([
      ["shared", 10, 10, []],
      ["remote", 4, 4, []],
    ]);
    expect(usage?.projects.map((row) => row.environmentLabel)).toEqual(["laptop", "server"]);
  });

  it("is null until a server splits its usage", () => {
    expect(projectThreadUsage([environment(LAPTOP, null)], new Set(), "cost")).toBeNull();
  });
});

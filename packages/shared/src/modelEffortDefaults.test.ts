import { ProjectId, TaskGroupId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import { createModelSelection } from "./model.ts";
import { withMissingModelEffort } from "./modelEffortDefaults.ts";
import {
  resolveNewThreadDefaultModelSelection,
  resolveProjectSettings,
  resolveSavedDefaultModelOptions,
} from "./projectSettings.ts";
import { applyServerSettingsPatch } from "./serverSettings.ts";
import { resolveNewThreadModelSelection } from "./usageLimits.ts";

const codex = ProviderInstanceId.make("codex");
const claude = ProviderInstanceId.make("claudeAgent");
const projectId = ProjectId.make("project-1");
const taskGroupId = TaskGroupId.make("group-1");
const effort = (value: string) => ({ id: "reasoningEffort", value });
const fast = { id: "serviceTier", value: "fast" };
const sol = (...options: ReadonlyArray<{ id: string; value: string }>) =>
  createModelSelection(codex, "gpt-5.4", options);

const settings = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
  defaultModelSelection: sol(effort("low"), fast),
  modelDefaultOptions: { [codex]: { "gpt-5.4": [effort("medium"), fast] } },
  taskGroupDefaultModels: { [taskGroupId]: sol(effort("low")) },
  modelEffortDefaults: { [codex]: { "gpt-5.4": effort("xhigh") } },
});

describe("a model's fixed effort", () => {
  it("replaces the effort of every default a new thread can start from, and keeps other options", () => {
    expect(resolveProjectSettings(settings, projectId).settings.defaultModelSelection).toEqual(
      sol(effort("xhigh"), fast),
    );
    expect(resolveNewThreadDefaultModelSelection(settings, projectId, null, taskGroupId)).toEqual(
      sol(effort("xhigh")),
    );
    const model = { instanceId: codex, model: "gpt-5.4" };
    expect(resolveSavedDefaultModelOptions(settings, { projectId }, model)).toEqual([
      effort("xhigh"),
      fast,
    ]);
    expect(resolveSavedDefaultModelOptions(settings, { projectId, taskGroupId }, model)).toEqual([
      effort("xhigh"),
    ]);
  });

  it("applies to a model nothing else is remembered for, and leaves other models alone", () => {
    const only = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      modelEffortDefaults: { [claude]: { "claude-opus-5-6": { id: "effort", value: "max" } } },
    });
    const saved = (model: string) =>
      resolveSavedDefaultModelOptions(only, { projectId }, { instanceId: claude, model });
    expect(saved("claude-opus-5-6")).toEqual([{ id: "effort", value: "max" }]);
    expect(saved("claude-haiku-5-5")).toBeUndefined();
  });

  it("yields to an effort an explicit selection names", () => {
    expect(withMissingModelEffort(settings, sol(effort("low")))).toEqual(sol(effort("low")));
    expect(withMissingModelEffort(settings, sol(fast))).toEqual(sol(fast, effort("xhigh")));
  });

  it("fills the fallback model that replaces a spent default", () => {
    const provider = (instanceId: ProviderInstanceId, usedPercent: number): ServerProvider => ({
      instanceId,
      driver: ProviderDriverKind.make(instanceId),
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-09-03T11:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
      usageLimits: {
        checkedAt: "2026-09-03T11:00:00.000Z",
        windows: [
          {
            id: "five_hour",
            kind: "session",
            label: "Session",
            usedPercent,
            resetsAt: "2026-09-03T14:00:00.000Z",
          },
        ],
      },
    });
    const resolve = (fallbackSelection: typeof settings.fallbackModelSelection) =>
      resolveNewThreadModelSelection({
        defaultSelection: createModelSelection(claude, "claude-opus-5-6"),
        fallbackSelection,
        providers: [provider(claude, 100), provider(codex, 10)],
        settings,
        now: Date.parse("2026-09-03T12:00:00.000Z"),
      }).selection;
    expect(resolve(sol())).toEqual(sol(effort("xhigh")));
    expect(resolve(sol(effort("low")))).toEqual(sol(effort("low")));
  });
});

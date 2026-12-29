import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS, DEFAULT_UNIFIED_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import { useState } from "react";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { ModelEffortList } from "./ModelEffortDefaults";
import { clearEffortsPatch, countFixedEfforts } from "./modelEffortDefaults.logic";

const claude = ProviderInstanceId.make("claudeAgent");
const codex = ProviderInstanceId.make("codex");

const levels = (id: string, ...values: ReadonlyArray<[id: string, label: string]>) => ({
  optionDescriptors: [
    {
      id,
      label: "Reasoning",
      type: "select" as const,
      role: "reasoning" as const,
      options: values.map(([value, label]) => ({ id: value, label })),
    },
  ],
});
const claudeLevels = levels("effort", ["low", "Low"], ["high", "High"], ["max", "Max"]);
const codexLevels = levels("reasoningEffort", ["low", "Low"], ["xhigh", "Extra High"]);
const thinking = {
  optionDescriptors: [{ id: "thinking", label: "Thinking", type: "boolean" as const }],
};

const provider = (
  instanceId: ProviderInstanceId,
  displayName: string,
  models: ReadonlyArray<
    [slug: string, name: string, capabilities: typeof claudeLevels | typeof thinking | null]
  >,
): ServerProvider => ({
  instanceId,
  driver: ProviderDriverKind.make(instanceId),
  displayName,
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-12-21T00:00:00.000Z",
  models: models.map(([slug, name, capabilities]) => ({
    slug,
    name,
    isCustom: false,
    capabilities,
  })),
  slashCommands: [],
  skills: [],
});

const entries = deriveProviderInstanceEntries([
  provider(claude, "Claude", [
    ["claude-opus-5-6", "Opus 5.6", claudeLevels],
    ["claude-sonnet-5-6", "Sonnet 5.6", claudeLevels],
    ["claude-haiku-5-5", "Haiku 5.5", thinking],
  ]),
  provider(codex, "Codex", [
    ["gpt-6.2-sol", "GPT-6.2 Sol", codexLevels],
    ["gpt-6.2-mini", "GPT-6.2 Mini", null],
  ]),
]);

const starred: ServerSettings = {
  ...DEFAULT_SERVER_SETTINGS,
  favorites: [{ provider: codex, model: "gpt-6.2-sol" }],
};

const effortOf = (model: string) =>
  page.getByRole("combobox", { name: `Default effort for ${model}` });

async function choose(model: string, level: string) {
  await userEvent.click(effortOf(model));
  await userEvent.click(page.getByRole("option", { name: level, exact: true }));
}

/** The list over settings that change as the server would change them, one per environment. */
function list(initial: ReadonlyArray<ServerSettings>) {
  const saved = { current: initial };
  function List() {
    const [settings, setSettings] = useState(initial);
    saved.current = settings;
    return (
      <ModelEffortList
        entries={entries}
        settings={{ ...DEFAULT_UNIFIED_SETTINGS, favorites: settings[0]!.favorites ?? [] }}
        targets={settings.map((entry) => ({ settings: entry }))}
        onChange={(patch) =>
          setSettings((current) => current.map((entry) => applyServerSettingsPatch(entry, patch)))
        }
      />
    );
  }
  return { saved, ui: <List /> };
}

it("sets, shows and clears a default effort per model", async () => {
  const { saved, ui } = list([starred]);
  await using screen = await render(ui);

  await expect
    .element(screen.getByRole("region", { name: "Favorites" }).getByText("GPT-6.2 Sol"))
    .toBeVisible();
  await expect.element(screen.getByText("GPT-6.2 Mini")).not.toBeInTheDocument();
  await expect.element(effortOf("Opus 5.6")).toHaveTextContent("Last used");

  await choose("Opus 5.6", "Max");
  await choose("GPT-6.2 Sol", "Extra High");
  await choose("Haiku 5.5", "Off");
  await expect.element(effortOf("Opus 5.6")).toHaveTextContent("Max");
  await expect.element(effortOf("Haiku 5.5")).toHaveTextContent("Off");
  expect(saved.current[0]!.modelEffortDefaults).toEqual({
    [claude]: {
      "claude-opus-5-6": { id: "effort", value: "max" },
      "claude-haiku-5-5": { id: "thinking", value: false },
    },
    [codex]: { "gpt-6.2-sol": { id: "reasoningEffort", value: "xhigh" } },
  });

  await choose("Haiku 5.5", "Last used");
  await expect.element(effortOf("Haiku 5.5")).toHaveTextContent("Last used");
  const settings = saved.current[0]!;
  expect(countFixedEfforts(settings)).toBe(2);
  expect(
    applyServerSettingsPatch(settings, clearEffortsPatch([{ settings }])).modelEffortDefaults,
  ).toEqual({});
});

it("shows Mixed where environments set different efforts, and sets them all at once", async () => {
  const { saved, ui } = list(
    ["low", "max"].map((value) =>
      applyServerSettingsPatch(starred, {
        modelEffortDefaults: { [claude]: { "claude-opus-5-6": { id: "effort", value } } },
      }),
    ),
  );
  await using _screen = await render(ui);
  await expect.element(effortOf("Opus 5.6")).toHaveTextContent("Mixed");

  await choose("Opus 5.6", "High");
  await expect.element(effortOf("Opus 5.6")).toHaveTextContent("High");
  expect(
    saved.current.map((settings) => settings.modelEffortDefaults[claude]?.["claude-opus-5-6"]),
  ).toEqual([
    { id: "effort", value: "high" },
    { id: "effort", value: "high" },
  ]);
});

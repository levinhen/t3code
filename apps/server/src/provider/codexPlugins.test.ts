import { assert, describe, it } from "@effect/vitest";
import type * as CodexSchema from "effect-codex-app-server/schema";

import { codexInstalledPlugins } from "./codexPlugins.ts";

describe("Codex plugins", () => {
  it("lists installed plugins by Codex's display name, origin and switch", () => {
    const response = {
      marketplaces: [
        {
          name: "openai-curated-remote",
          plugins: [
            {
              id: "github@openai-curated-remote",
              name: "github",
              installed: true,
              enabled: false,
              version: "0.1.13",
              interface: {
                displayName: "GitHub",
                shortDescription: "Triage PRs and issues",
                developerName: "OpenAI",
              },
            },
            { id: "gmail@openai-curated-remote", name: "gmail", installed: false, enabled: false },
            {
              id: "sites@openai-curated-remote",
              name: "sites",
              installed: true,
              enabled: true,
              installPolicy: "INSTALLED_BY_DEFAULT",
              interface: { developerName: "OpenAI" },
            },
          ],
        },
        {
          name: "openai-bundled",
          plugins: [
            {
              id: "codex-app-tools@openai-bundled",
              name: "codex-app-tools",
              installed: true,
              enabled: true,
            },
          ],
        },
        {
          name: "local-test",
          plugins: [{ id: "notes@local-test", name: "notes", installed: true, enabled: true }],
        },
      ],
    } as unknown as CodexSchema.V2PluginInstalledResponse;

    assert.deepEqual(codexInstalledPlugins(response), [
      {
        id: "github@openai-curated-remote",
        name: "GitHub",
        description: "Triage PRs and issues",
        version: "0.1.13",
        origin: "official",
        enabled: false,
      },
      { id: "sites@openai-curated-remote", name: "sites", origin: "builtIn", enabled: true },
      {
        id: "codex-app-tools@openai-bundled",
        name: "codex-app-tools",
        origin: "builtIn",
        enabled: true,
      },
      { id: "notes@local-test", name: "notes", enabled: true },
    ]);
  });
});

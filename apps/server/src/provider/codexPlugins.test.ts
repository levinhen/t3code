import { assert, describe, it } from "@effect/vitest";
import type * as CodexSchema from "effect-codex-app-server/schema";

import { codexInstalledPlugins } from "./codexPlugins.ts";

describe("Codex plugins", () => {
  it("lists installed plugins by Codex's display name and switch", () => {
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
              interface: { displayName: "GitHub", shortDescription: "Triage PRs and issues" },
            },
            { id: "gmail@openai-curated-remote", name: "gmail", installed: false, enabled: false },
            {
              id: "codex-app-tools@openai-bundled",
              name: "codex-app-tools",
              installed: true,
              enabled: true,
            },
          ],
        },
      ],
    } as unknown as CodexSchema.V2PluginInstalledResponse;

    assert.deepEqual(codexInstalledPlugins(response), [
      {
        id: "github@openai-curated-remote",
        name: "GitHub",
        description: "Triage PRs and issues",
        version: "0.1.13",
        enabled: false,
      },
      { id: "codex-app-tools@openai-bundled", name: "codex-app-tools", enabled: true },
    ]);
  });
});

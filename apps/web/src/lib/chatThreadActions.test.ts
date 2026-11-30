import { ProviderInstanceId, type ModelSelection } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { draftModelSelectionApplies, hasExplicitComposerModelSelection } from "./chatThreadActions";

const CODEX_INSTANCE = ProviderInstanceId.make("codex");
const CODEX_SELECTION: ModelSelection = {
  instanceId: CODEX_INSTANCE,
  model: "gpt-5.4",
};

describe("chatThreadActions", () => {
  it("recognizes explicit composer model picks only when the active provider has a selection", () => {
    expect(
      hasExplicitComposerModelSelection({
        activeProvider: CODEX_INSTANCE,
        modelSelectionByProvider: { [CODEX_INSTANCE]: CODEX_SELECTION },
        modelSelectionExplicit: true,
      }),
    ).toBe(true);
    expect(
      hasExplicitComposerModelSelection({
        activeProvider: CODEX_INSTANCE,
        modelSelectionByProvider: { [CODEX_INSTANCE]: CODEX_SELECTION },
      }),
    ).toBe(false);
  });

  it("ignores seeded draft selections once a thread has started", () => {
    expect(draftModelSelectionApplies({}, false)).toBe(true);
    expect(draftModelSelectionApplies({}, true)).toBe(false);
    expect(draftModelSelectionApplies({ modelSelectionExplicit: true }, true)).toBe(true);
  });
});

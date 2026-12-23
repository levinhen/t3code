import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { frequentComposerModels } from "./frequentComposerModels.ts";

const choice = (id: string) => {
  const [instance = "", model = ""] = id.split(":");
  const driver = instance.startsWith("acp") ? "acpRegistry" : instance.replace(/-work$/u, "");
  return {
    instanceId: ProviderInstanceId.make(instance),
    model,
    driverKind: ProviderDriverKind.make(driver),
  };
};

function picks(frequent: string[], current: string, gone: string[] = []): string[] {
  return frequentComposerModels(frequent.map(choice), choice(current), (instanceId, model) => {
    const id = `${instanceId}:${model}`;
    return gone.includes(id) ? undefined : choice(id);
  }).map(({ instanceId, model }) => `${instanceId}:${model}`);
}

describe("frequentComposerModels", () => {
  it("offers the most used model of three subscriptions", () => {
    expect(
      picks(
        ["agy:neon", "claude:opus", "agy:carbon", "codex:astra", "codex:sol", "cursor:grok"],
        "claude:opus",
      ),
    ).toEqual(["agy:neon", "codex:astra", "cursor:grok"]);
  });

  it("fills up with another model of the current subscription, last", () => {
    expect(picks(["claude:opus", "claude:sonnet", "agy:neon"], "claude:opus")).toEqual([
      "agy:neon",
      "claude:sonnet",
    ]);
  });

  it("counts two accounts of one provider once, and each registry agent on its own", () => {
    expect(
      picks(["codex-work:astra", "codex:astra", "acp_kimi:k3", "acp_buddy:k3"], "claude:opus"),
    ).toEqual(["codex-work:astra", "acp_kimi:k3", "acp_buddy:k3"]);
  });

  it("moves on to the next model when the client no longer offers one", () => {
    expect(picks(["agy:neon", "agy:carbon"], "claude:opus", ["agy:neon"])).toEqual(["agy:carbon"]);
  });
});

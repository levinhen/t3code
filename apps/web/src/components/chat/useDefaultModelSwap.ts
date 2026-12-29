import type { ProjectId, TaskGroupId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import { resolveNewThreadDefaultModelSelection } from "@t3tools/shared/projectSettings";
import { msg, useMessages } from "gt-react";
import { useEffect } from "react";

import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { useClientSettings } from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { isMacPlatform } from "../../lib/utils";
import { resolveProjectDefaultProviderModelSelection } from "../../providerInstances";
import { recordBehavior } from "../../state/behaviorLog";
import { toastManager } from "../ui/toast";
import {
  createModifierDoubleTap,
  type ModelRef,
  resolveDefaultModelSwapTarget,
} from "./defaultModelSwap.logic";
import { isSideChatShortcutTarget } from "./useChatShortcuts";

/**
 * Double-tapping left Command (left Control off macOS) swaps the composer between the
 * scope's default model and the global default, without saving either as a new default.
 */
export function useDefaultModelSwap(input: {
  readonly enabled: boolean;
  readonly thread: ScopedThreadRef | null;
  readonly settings: UnifiedSettings;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly projectId: ProjectId | null;
  readonly project: Parameters<typeof resolveNewThreadDefaultModelSelection>[2];
  readonly taskGroupId: TaskGroupId | null;
  readonly readShownModel: () => ModelRef | null;
  readonly selectModel: (selection: ModelRef) => void;
}) {
  const { settings, providers, projectId, project, taskGroupId, readShownModel, selectModel } =
    input;
  const m = useMessages();
  const doubleTapEnabled = useClientSettings((client) => client.defaultModelSwapEnabled);
  const enabled = input.enabled && doubleTapEnabled;
  const swap = useStableCallback(() => {
    // An unset default is the automatic pick the composer shows, not "no default".
    const shown = readShownModel();
    const scopeDefault =
      resolveNewThreadDefaultModelSelection(settings, projectId, project, taskGroupId) ??
      resolveProjectDefaultProviderModelSelection(providers, settings, projectId);
    const target = resolveDefaultModelSwapTarget({
      shown,
      scopeDefault,
      globalDefault:
        settings.defaultModelSelection ??
        resolveProjectDefaultProviderModelSelection(providers, settings, null),
    });
    if (target) {
      selectModel(target);
      recordBehavior("default_model_swap.swapped", {
        thread: input.thread,
        data: {
          to: target === scopeDefault ? "scope_default" : "global_default",
          fromModel: shown?.model ?? "",
          toModel: target.model,
        },
      });
      return;
    }
    toastManager.add({
      type: "info",
      title: m(msg("Only one default model here")),
      description: m(
        msg("Pick another model in a new thread here to save it as this project's default."),
      ),
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the window keyboard listeners that detect the double tap
  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
    const tap = createModifierDoubleTap(
      isMacPlatform(navigator.platform) ? "MetaLeft" : "ControlLeft",
    );
    const onKeyDown = (event: KeyboardEvent) => tap.keydown(event, performance.now());
    const onKeyUp = (event: KeyboardEvent) => {
      if (!tap.keyup(event, performance.now())) return;
      if (isCommandPaletteOpen() || isSideChatShortcutTarget(event.target)) return;
      if (event.target instanceof Element && event.target.closest("[data-keybinding-capture]"))
        return;
      swap();
    };
    const onReset = () => tap.reset();
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("pointerdown", onReset, true);
    window.addEventListener("blur", onReset);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("pointerdown", onReset, true);
      window.removeEventListener("blur", onReset);
    };
  }, [enabled, swap]);
}

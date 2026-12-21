import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { ArrowRightIcon, CheckIcon } from "lucide-react";

import { useThreadActions } from "../../hooks/useThreadActions";
import { shortcutLabelForCommand } from "../../keybindings";
import { goToNextNeedsYou } from "../../shortcuts/nextNeedsYouCommand";
import { useThreadShell } from "../../state/entities";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { useEnvironmentScopeDenied } from "../../state/session";
import { nextNeedsYouOthersCountAtom } from "../../state/statusBoard";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { ComposerBanner } from "./ComposerBanner";

function useNextNeedsYou(currentThreadKey: string | null) {
  const gt = useGT();
  const m = useMessages();
  const router = useRouter();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const count = useAtomValue(nextNeedsYouOthersCountAtom(currentThreadKey));
  const shortcut = shortcutLabelForCommand(keybindings, "thread.nextNeedsYou");
  return {
    count,
    tooltip: `${gt`Go to the next thread that needs you`}${shortcut ? ` (${shortcut})` : ""}`,
    ariaLabel: gt`Next thread that needs you, ${{ count }} waiting`,
    label: gt({
      context: "thread title bar button: go to the next thread that needs the user",
    })`Next`,
    go: () => goToNextNeedsYou(router, m),
  };
}

/** The title bar's way to "next needs you", for users who don't use its shortcut. */
export function NextNeedsYouButton(props: { readonly currentThreadKey: string | null }) {
  const next = useNextNeedsYou(props.currentThreadKey);
  if (next.count === 0) return null;
  return (
    <SharedTooltipTrigger
      label={next.tooltip}
      render={
        <Button
          size="xs"
          variant="outline"
          aria-label={next.ariaLabel}
          className="shrink-0 [-webkit-app-region:no-drag]"
          onClick={next.go}
        />
      }
    >
      {next.label}
      <span className="tabular-nums text-muted-foreground">{next.count}</span>
      <ArrowRightIcon />
    </SharedTooltipTrigger>
  );
}

/**
 * The same jump as a tab on the composer's top edge, where reading a reply ends. Hovering it
 * offers settling this thread on the way; the option grows leftward so the tab stays put.
 */
export function NextNeedsYouComposerTab(props: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const m = useMessages();
  const next = useNextNeedsYou(scopedThreadKey(props.threadRef));
  const shell = useThreadShell(props.threadRef);
  const triageDenied = useEnvironmentScopeDenied(
    props.threadRef.environmentId,
    AuthOrchestrationOperateScope,
  );
  const { settleThread } = useThreadActions();
  if (next.count === 0) return null;
  const canSettle = shell !== null && !triageDenied && shell.settledOverride !== "settled";
  const settleAndNext = () => {
    const threadRef = props.threadRef;
    next.go();
    void settleThread(threadRef).then((result) => {
      if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to settle thread`,
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`An error occurred.`,
        }),
      );
    });
  };
  return (
    <ComposerBanner.Root
      density="comfortable"
      width="content"
      data-composer-shoulder-tab
      // Pushed right on its own; beside another shoulder tab, that tab's margin already is.
      className="group/next-tab ml-auto [[data-composer-shoulder-tab]+&]:ml-0"
    >
      <div className="flex items-center gap-0.5">
        {canSettle ? (
          <SharedTooltipTrigger
            label={gt`Settle this thread and go to the next one`}
            render={
              <ComposerBanner.Row
                render={<button type="button" />}
                className="hidden w-auto group-focus-within/next-tab:grid group-hover/next-tab:grid"
                onPointerDown={(event) => event.preventDefault()}
                onClick={settleAndNext}
              />
            }
          >
            <ComposerBanner.Icon>
              <CheckIcon />
            </ComposerBanner.Icon>
            <ComposerBanner.Content className="pe-1.5">
              {gt({
                context: "composer tab option: settle this thread, then open the next one",
              })`Settle and next`}
            </ComposerBanner.Content>
          </SharedTooltipTrigger>
        ) : null}
        <SharedTooltipTrigger
          label={next.tooltip}
          render={
            <ComposerBanner.Row
              render={<button type="button" />}
              aria-label={next.ariaLabel}
              className="w-auto"
              onPointerDown={(event) => event.preventDefault()}
              onClick={next.go}
            />
          }
        >
          <ComposerBanner.Icon>
            <ArrowRightIcon />
          </ComposerBanner.Icon>
          <ComposerBanner.Content>{next.label}</ComposerBanner.Content>
          <ComposerBanner.Actions>
            <ComposerBanner.Count>{next.count}</ComposerBanner.Count>
          </ComposerBanner.Actions>
        </SharedTooltipTrigger>
      </div>
    </ComposerBanner.Root>
  );
}

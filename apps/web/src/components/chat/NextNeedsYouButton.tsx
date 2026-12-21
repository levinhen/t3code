import { useAtomValue } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { ArrowRightIcon } from "lucide-react";

import { shortcutLabelForCommand } from "../../keybindings";
import { goToNextNeedsYou } from "../../shortcuts/nextNeedsYouCommand";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { nextNeedsYouOthersCountAtom } from "../../state/statusBoard";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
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

/** The same jump as a tab on the composer's top edge, where reading a reply ends. */
export function NextNeedsYouComposerTab(props: { readonly currentThreadKey: string }) {
  const next = useNextNeedsYou(props.currentThreadKey);
  if (next.count === 0) return null;
  return (
    <ComposerBanner.Root
      density="comfortable"
      width="content"
      data-composer-shoulder-tab
      // Pushed right on its own; beside another shoulder tab, that tab's margin already is.
      className="ml-auto [[data-composer-shoulder-tab]+&]:ml-0"
    >
      <SharedTooltipTrigger
        label={next.tooltip}
        render={
          <ComposerBanner.Row
            render={<button type="button" />}
            aria-label={next.ariaLabel}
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
    </ComposerBanner.Root>
  );
}

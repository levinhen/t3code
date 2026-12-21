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

/** The title bar's way to "next needs you", for users who don't use its shortcut. */
export function NextNeedsYouButton(props: { readonly currentThreadKey: string | null }) {
  const gt = useGT();
  const m = useMessages();
  const router = useRouter();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const count = useAtomValue(nextNeedsYouOthersCountAtom(props.currentThreadKey));
  if (count === 0) return null;
  const shortcut = shortcutLabelForCommand(keybindings, "thread.nextNeedsYou");
  return (
    <SharedTooltipTrigger
      label={`${gt`Go to the next thread that needs you`}${shortcut ? ` (${shortcut})` : ""}`}
      render={
        <Button
          size="xs"
          variant="outline"
          aria-label={gt`Next thread that needs you, ${{ count }} waiting`}
          className="shrink-0 [-webkit-app-region:no-drag]"
          onClick={() => goToNextNeedsYou(router, m)}
        />
      }
    >
      {gt({ context: "thread title bar button: go to the next thread that needs the user" })`Next`}
      <span className="tabular-nums text-muted-foreground">{count}</span>
      <ArrowRightIcon />
    </SharedTooltipTrigger>
  );
}

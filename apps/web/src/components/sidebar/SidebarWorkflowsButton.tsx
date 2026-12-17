import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { WorkflowIcon } from "lucide-react";

import { serverEnvironment } from "../../state/server";
import { useWorkflowEnvironmentIds } from "../workflows/useWorkflowEnvironmentIds";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenuButton, SidebarMenuItem, useSidebarMobile } from "../ui/sidebar";

/** The sidebar footer's way to Workflows, counting the runs that wait on the user. */
export function SidebarWorkflowsButton() {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const environmentIds = useWorkflowEnvironmentIds();
  const needsYou = useAtomValue(
    serverEnvironment.workflowCountsAcross(JSON.stringify(environmentIds.toSorted())),
  );
  const label =
    needsYou > 0
      ? gt({
          context: "sidebar link to workflows, with how many runs wait on the user",
        })`Workflows · ${{
          count: needsYou,
        }} waiting on you`
      : gt({ context: "sidebar link to the workflows page" })`Workflows`;
  return (
    <SidebarMenuItem className="relative shrink-0">
      <SharedTooltipTrigger
        render={
          <SidebarMenuButton
            aria-label={label}
            size="icon"
            onClick={() => {
              if (isMobile) setOpenMobile(false);
              void navigate({ to: "/workflows" });
            }}
          >
            <WorkflowIcon />
          </SidebarMenuButton>
        }
        label={label}
      />
      {needsYou > 0 ? (
        <span
          aria-hidden
          className="pointer-events-none absolute top-0.5 right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-warning-foreground px-1 text-3xs leading-none font-semibold text-background tabular-nums"
        >
          {needsYou > 9 ? "9+" : needsYou}
        </span>
      ) : null}
    </SidebarMenuItem>
  );
}

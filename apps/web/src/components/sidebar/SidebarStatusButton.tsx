import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { SquareKanbanIcon } from "lucide-react";

import { useStatusNeedsYouCount } from "../../state/statusBoard";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenuButton, SidebarMenuItem, useSidebarMobile } from "../ui/sidebar";

/** The sidebar footer's way to Status, counting the threads that need the user or just finished. */
export function SidebarStatusButton() {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const count = useStatusNeedsYouCount();
  const label =
    count > 0
      ? gt({
          context:
            "sidebar link to the status page, with how many threads need the user or just finished",
        })`Status · ${{ count }} waiting on you`
      : gt({ context: "page that lists threads by what they are doing" })`Status`;
  return (
    <SidebarMenuItem className="relative shrink-0">
      <SharedTooltipTrigger
        render={
          <SidebarMenuButton
            aria-label={label}
            size="icon"
            onClick={() => {
              if (isMobile) setOpenMobile(false);
              void navigate({ to: "/status" });
            }}
          >
            <SquareKanbanIcon />
          </SidebarMenuButton>
        }
        label={label}
      />
      {count > 0 ? (
        <span
          aria-hidden
          className="pointer-events-none absolute top-0.5 right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-primary px-1 text-3xs leading-none font-semibold text-primary-foreground tabular-nums"
        >
          {count > 9 ? "9+" : count}
        </span>
      ) : null}
    </SidebarMenuItem>
  );
}

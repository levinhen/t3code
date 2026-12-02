import { ComposerControl, ComposerSelectControl } from "./chat/ComposerControl";
import { ComposerContextLabel } from "./ComposerContextLabel";
import { FolderGit2Icon, FolderGitIcon, FolderIcon } from "lucide-react";
import { memo, type MouseEvent as ReactMouseEvent } from "react";
import { msg, T, useGT, useMessages } from "gt-react";

import {
  type RecentWorktree,
  resolveCurrentWorkspaceLabel,
  resolveEnvModeLabel,
  resolveLockedWorkspaceLabel,
  resolveRecentWorktreeLabel,
  type EnvMode,
} from "./BranchToolbar.logic";
import { useComposerMenuProps } from "./chat/composerEventScope";
import { RecentWorktreeItemContent } from "./RecentWorktreeItemContent";
import { CheckboxMark } from "./ui/checkbox";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectValue,
} from "./ui/select";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";
import { useAtomValue } from "@effect/atom-react";
import { shortcutLabelForCommand } from "../keybindings";
import { primaryServerKeybindingsAtom } from "../state/server";

const RECENT_WORKTREE_SELECT_VALUE_PREFIX = "recent-worktree:";
const CURRENT_WORKTREE_SELECT_VALUE = "current-worktree";
const NEW_WORKTREE_SELECT_VALUE = "new-worktree";

interface BranchToolbarEnvModeSelectorProps {
  forceNewWorktree?: boolean;
  envLocked: boolean;
  effectiveEnvMode: EnvMode;
  activeWorktreePath: string | null;
  onEnvModeChange: (mode: EnvMode) => void;
  recentWorktrees?: readonly RecentWorktree[];
  onUseRecentWorktree?: (worktree: RecentWorktree) => void;
  /** Set while a new thread sits in a worktree it picked, to move it back to the project folder. */
  onUseLocalCheckout?: (() => void) | null;
}

export const BranchToolbarEnvModeSelector = memo(function BranchToolbarEnvModeSelector({
  forceNewWorktree = false,
  envLocked,
  effectiveEnvMode,
  activeWorktreePath,
  onEnvModeChange,
  recentWorktrees = [],
  onUseRecentWorktree,
  onUseLocalCheckout = null,
}: BranchToolbarEnvModeSelectorProps) {
  const gt = useGT();
  const m = useMessages();
  const composerFloatingLayerProps = useComposerMenuProps();
  const shortcutLabel = shortcutLabelForCommand(
    useAtomValue(primaryServerKeybindingsAtom),
    "composer.workspace",
  );
  const shownRecentWorktrees = onUseRecentWorktree ? recentWorktrees : [];
  // The box reads "runs in a worktree"; which one is picked beside it once checked.
  const usesWorktree = effectiveEnvMode === "worktree" || activeWorktreePath !== null;
  // A worktree the thread already sits in can only be left through onUseLocalCheckout.
  const canLeaveWorktree = activeWorktreePath === null || onUseLocalCheckout !== null;
  const worktreeSelectValue = activeWorktreePath
    ? CURRENT_WORKTREE_SELECT_VALUE
    : NEW_WORKTREE_SELECT_VALUE;
  const worktreeItems = [
    ...(activeWorktreePath
      ? [
          {
            value: CURRENT_WORKTREE_SELECT_VALUE,
            label: resolveCurrentWorkspaceLabel(activeWorktreePath, m),
          },
        ]
      : []),
    { value: NEW_WORKTREE_SELECT_VALUE, label: resolveEnvModeLabel("worktree", m) },
    ...shownRecentWorktrees.map((worktree, index) => ({
      value: `${RECENT_WORKTREE_SELECT_VALUE_PREFIX}${index}`,
      label: resolveRecentWorktreeLabel(worktree),
    })),
  ];

  const stopContextMenuMouseDown = (event: ReactMouseEvent) => {
    if (event.button !== 0 || event.ctrlKey) {
      event.stopPropagation();
    }
  };

  const toggleWorktree = () => {
    if (!usesWorktree) {
      // Checking the box starts a new worktree; the picker beside it offers existing ones.
      onEnvModeChange("worktree");
      return;
    }
    if (activeWorktreePath !== null) {
      onUseLocalCheckout?.();
      return;
    }
    onEnvModeChange("local");
  };

  if (envLocked || forceNewWorktree) {
    const lockedRow = (
      <span
        className="inline-flex h-7 min-w-0 items-center gap-1.5 border border-transparent px-1.75 font-normal text-muted-foreground/70 text-sm sm:h-6 sm:text-xs"
        data-composer-context-control
      >
        {activeWorktreePath ? (
          <FolderGitIcon className="size-3" />
        ) : effectiveEnvMode === "worktree" ? (
          <FolderGit2Icon className="size-3" />
        ) : (
          <FolderIcon className="size-3" />
        )}
        <ComposerContextLabel>
          {forceNewWorktree
            ? resolveEnvModeLabel("worktree", m)
            : resolveLockedWorkspaceLabel(activeWorktreePath, effectiveEnvMode, m)}
        </ComposerContextLabel>
      </span>
    );

    return (
      <Tooltip>
        <TooltipTrigger render={lockedRow} />
        <TooltipPopup>
          {forceNewWorktree
            ? gt("Each model starts in its own worktree.")
            : (activeWorktreePath ??
              resolveLockedWorkspaceLabel(activeWorktreePath, effectiveEnvMode, m))}
        </TooltipPopup>
      </Tooltip>
    );
  }

  // One tree for both states, so toggling from the keyboard keeps focus on the box.
  const worktreeToggle = (
    <Tooltip disabled={usesWorktree}>
      <TooltipTrigger
        render={
          <ComposerControl
            size="xs"
            className="min-w-0 shrink-0"
            role="checkbox"
            aria-checked={usesWorktree}
            disabled={!canLeaveWorktree}
            // Unchecked, the shortcut checks the box; checked, it opens the worktree picker instead.
            data-composer-shortcut={usesWorktree ? undefined : "composer.workspace"}
            data-composer-context-control
            onMouseDownCapture={stopContextMenuMouseDown}
            onClick={toggleWorktree}
          />
        }
      >
        <CheckboxMark checked={usesWorktree} className="size-3.5 sm:size-3.5" />
        <ComposerContextLabel>{m(msg("Worktree"))}</ComposerContextLabel>
      </TooltipTrigger>
      <TooltipPopup>
        {resolveEnvModeLabel("local", m)}
        {shortcutLabel ? ` · ${shortcutLabel}` : null}
      </TooltipPopup>
    </Tooltip>
  );

  return (
    <>
      {worktreeToggle}
      {usesWorktree ? (
        <Select
          modal={false}
          value={worktreeSelectValue}
          onValueChange={(value: string | null) => {
            if (value === NEW_WORKTREE_SELECT_VALUE) {
              onEnvModeChange("worktree");
              return;
            }
            if (value?.startsWith(RECENT_WORKTREE_SELECT_VALUE_PREFIX)) {
              const worktree =
                shownRecentWorktrees[
                  Number(value.slice(RECENT_WORKTREE_SELECT_VALUE_PREFIX.length))
                ];
              if (worktree) onUseRecentWorktree?.(worktree);
            }
          }}
          items={worktreeItems}
        >
          <Tooltip>
            <TooltipTrigger
              render={
                <ComposerSelectControl
                  size="xs"
                  className="min-w-0 shrink"
                  aria-label={gt("Workspace")}
                  data-composer-shortcut="composer.workspace"
                  data-composer-context-control
                  onMouseDownCapture={stopContextMenuMouseDown}
                />
              }
            >
              {activeWorktreePath ? (
                <FolderGitIcon className="size-3" />
              ) : (
                <FolderGit2Icon className="size-3" />
              )}
              <ComposerContextLabel>
                <SelectValue />
              </ComposerContextLabel>
            </TooltipTrigger>
            <TooltipPopup>
              {activeWorktreePath ?? resolveEnvModeLabel("worktree", m)}
              {shortcutLabel ? ` · ${shortcutLabel}` : null}
            </TooltipPopup>
          </Tooltip>
          <SelectPopup
            alignItemWithTrigger={false}
            {...composerFloatingLayerProps}
            className={
              shownRecentWorktrees.length > 0 ? "w-[min(21rem,calc(100vw-2rem))]" : undefined
            }
          >
            <SelectGroup>
              <SelectGroupLabel>{m(msg("Worktree"))}</SelectGroupLabel>
              {activeWorktreePath ? (
                <SelectItem value={CURRENT_WORKTREE_SELECT_VALUE}>
                  <span className="inline-flex items-center gap-1.5">
                    <FolderGitIcon className="size-3" />
                    {resolveCurrentWorkspaceLabel(activeWorktreePath, m)}
                  </span>
                </SelectItem>
              ) : null}
              <SelectItem value={NEW_WORKTREE_SELECT_VALUE}>
                <span className="inline-flex items-center gap-1.5">
                  <FolderGit2Icon className="size-3" />
                  {resolveEnvModeLabel("worktree", m)}
                </span>
              </SelectItem>
            </SelectGroup>
            {shownRecentWorktrees.length > 0 ? (
              <SelectGroup>
                <SelectGroupLabel>
                  <T>Recent worktrees</T>
                </SelectGroupLabel>
                {shownRecentWorktrees.map((worktree, index) => (
                  <SelectItem
                    key={worktree.worktreePath}
                    value={`${RECENT_WORKTREE_SELECT_VALUE_PREFIX}${index}`}
                  >
                    <RecentWorktreeItemContent worktree={worktree} />
                  </SelectItem>
                ))}
              </SelectGroup>
            ) : null}
          </SelectPopup>
        </Select>
      ) : null}
    </>
  );
});

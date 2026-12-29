import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { previewRuntimeTabId } from "../../browser/previewRuntimeTabId";
import { usePreviewPanelInlineSize } from "../../hooks/usePreviewPanelInlineSize";
import { useThreadPreviewState } from "../../previewStateStore";
import { useRightPanelStore } from "../../rightPanelStore";
import { RightPanelSheet } from "../RightPanelSheet";
import { RightPanelTabs, type RightPanelTabsProps } from "../RightPanelTabs";
import { useThreadTaskGroup } from "../room/useThreadTaskGroup";

type ChatRightPanelProps = Omit<
  RightPanelTabsProps,
  | "mode"
  | "inlineSize"
  | "maximized"
  | "previewSessions"
  | "desktopByTabId"
  | "previewRuntimeTabId"
  | "onAddNoticeBoard"
  | "widthStorageKey"
> & {
  readonly threadRef: ScopedThreadRef;
  readonly sheet: boolean;
  readonly maximized: boolean;
  readonly workspaceLayoutElement: HTMLElement | null;
  readonly widthStorageKey: string | undefined;
  readonly sheetAnimationDurationMs: number;
  readonly onCloseSheet: () => void;
};

/**
 * The right panel, inline beside the chat column or as a sheet on narrow
 * layouts. Resize drag width and browser preview session state live here rather
 * than in ChatView so frequent updates stay localized to the panel.
 */
export function ChatRightPanel(props: ChatRightPanelProps) {
  const {
    threadRef,
    sheet,
    workspaceLayoutElement,
    widthStorageKey,
    sheetAnimationDurationMs,
    onCloseSheet,
    maximized,
    layoutControls,
    ...tabs
  } = props;
  const inlineSize = usePreviewPanelInlineSize({
    container: workspaceLayoutElement,
    widthStorageKey,
  });
  const previewState = useThreadPreviewState(threadRef);
  const resolvePreviewRuntimeTabId = (tabId: string) =>
    previewRuntimeTabId(threadRef, previewState.serverEpoch, tabId);
  const onAddNoticeBoard = useThreadTaskGroup(threadRef)
    ? () => useRightPanelStore.getState().open(threadRef, "notice-board")
    : undefined;
  if (!sheet) {
    return (
      <RightPanelTabs
        {...tabs}
        onAddNoticeBoard={onAddNoticeBoard}
        mode="inline"
        maximized={maximized}
        inlineSize={inlineSize}
        previewSessions={previewState.sessions}
        desktopByTabId={previewState.desktopByTabId}
        previewRuntimeTabId={resolvePreviewRuntimeTabId}
      />
    );
  }
  return (
    <RightPanelSheet
      animationDurationMs={sheetAnimationDurationMs}
      open={tabs.open === true}
      onClose={onCloseSheet}
    >
      <RightPanelTabs
        {...tabs}
        onAddNoticeBoard={onAddNoticeBoard}
        mode="sheet"
        inlineSize={inlineSize}
        layoutControls={layoutControls}
        previewSessions={previewState.sessions}
        desktopByTabId={previewState.desktopByTabId}
        previewRuntimeTabId={resolvePreviewRuntimeTabId}
      />
    </RightPanelSheet>
  );
}

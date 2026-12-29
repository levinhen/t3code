import { useAtomValue } from "@effect/atom-react";
import type { MenuAction } from "@react-native-menu/menu";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";

import { appAtomRegistry } from "../../state/atom-registry";
import { threadAutoTranslate } from "../../state/threadAutoTranslate";
import { turnTranslation } from "../../state/turnTranslation";

const AUTO_TRANSLATE_ACTION_ID = "auto-translate";

interface ThreadTarget {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
}

/** The thread menu's auto-translate switch, offered where this connection may translate. */
export function useThreadAutoTranslateMenuItems(thread: ThreadTarget): MenuAction[] {
  const gt = useGT();
  const permitted = useAtomValue(turnTranslation.translate.permissionAtom(thread.environmentId));
  const enabled = useAtomValue(
    threadAutoTranslate.enabledAtom(scopeThreadRef(thread.environmentId, thread.id)),
  );
  if (!permitted) return [];
  return [
    {
      id: AUTO_TRANSLATE_ACTION_ID,
      title: gt`Translate agent messages automatically`,
      image: "translate",
      state: enabled ? "on" : "off",
    },
  ];
}

export function runThreadAutoTranslateMenuAction(event: string, thread: ThreadTarget): boolean {
  if (event !== AUTO_TRANSLATE_ACTION_ID) return false;
  void threadAutoTranslate.toggle(appAtomRegistry, scopeThreadRef(thread.environmentId, thread.id));
  return true;
}

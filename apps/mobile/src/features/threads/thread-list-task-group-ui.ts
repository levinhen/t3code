import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../../state/atom-registry";
import type { ThreadListTaskGroupUi } from "./threadListTaskGroups";

// Session state: groups open by default and their settled fold starts closed, as on web.
const taskGroupListUiAtom = Atom.make<ThreadListTaskGroupUi>({
  collapsedKeys: new Set<string>(),
  settledExpandedKeys: new Set<string>(),
}).pipe(Atom.keepAlive, Atom.withLabel("mobile:task-group-list-ui"));

export function useThreadListTaskGroupUi(): ThreadListTaskGroupUi {
  return useAtomValue(taskGroupListUiAtom);
}

function toggled(keys: ReadonlySet<string>, key: string, on: boolean): ReadonlySet<string> {
  if (keys.has(key) === on) return keys;
  const next = new Set(keys);
  if (on) next.add(key);
  else next.delete(key);
  return next;
}

function update(patch: (ui: ThreadListTaskGroupUi) => ThreadListTaskGroupUi) {
  const current = appAtomRegistry.get(taskGroupListUiAtom);
  const next = patch(current);
  if (next !== current) appAtomRegistry.set(taskGroupListUiAtom, next);
}

export function setTaskGroupCollapsed(groupKey: string, collapsed: boolean) {
  update((ui) => {
    const collapsedKeys = toggled(ui.collapsedKeys, groupKey, collapsed);
    return collapsedKeys === ui.collapsedKeys ? ui : { ...ui, collapsedKeys };
  });
}

export function setTaskGroupSettledExpanded(groupKey: string, expanded: boolean) {
  update((ui) => {
    const settledExpandedKeys = toggled(ui.settledExpandedKeys, groupKey, expanded);
    return settledExpandedKeys === ui.settledExpandedKeys ? ui : { ...ui, settledExpandedKeys };
  });
}

// A workflow defined in a project's folder of the workflows folder is named `<folder>/<name>`.
// The folder is matched to a project by the name of the project's own folder on disk.

/** The folder a workflow's name says it lives in, or none for a workflow of the whole server. */
export const workflowScopeOf = (name: string): string | undefined => {
  const at = name.indexOf("/");
  return at > 0 ? name.slice(0, at) : undefined;
};

/** `name` as a person reads it beside its folder's other workflows. */
export const workflowNameInScope = (name: string): string =>
  workflowScopeOf(name) === undefined ? name : name.slice(name.indexOf("/") + 1);

export const scopedWorkflowName = (scope: string | undefined, name: string): string =>
  scope === undefined ? name : `${scope}/${name}`;

const folderName = (root: string) => root.split(/[\\/]/).findLast((part) => part !== "") ?? "";

/** Whether the project at `workspaceRoot` is the one a workflows folder named `scope` is for. */
export const scopeIsForProject = (scope: string, workspaceRoot: string): boolean =>
  scope.toLowerCase() === folderName(workspaceRoot).toLowerCase();

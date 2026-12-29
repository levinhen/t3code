import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { BotIcon, FileCode2Icon, PlusIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useScratchProject } from "../../hooks/useScratchProject";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";

export const WORKFLOWS_SKILL_URL =
  "https://github.com/pingdotgg/t3code/blob/main/skills/t3-workflows/SKILL.md";

/** Opens a draft thread that asks an agent to write a workflow; the user says what it does. */
export function useAskAgentForWorkflow(environmentId: EnvironmentId) {
  const gt = useGT();
  const { openScratchProject } = useScratchProject();
  const handleNewThread = useNewThreadHandler();
  const definition = useEnvironmentQuery(
    serverEnvironment.workflowDefinition({ environmentId, input: {} }),
  );
  return async () => {
    const project = await openScratchProject(environmentId);
    if (project === null) return;
    const directory = definition.data?.directory ?? "~/.t3/workflows";
    const prompt = `${gt`Write a T3 Code workflow as a .ts file in ${{ directory }}. Follow the t3-workflows skill if you have it, or the guide at ${{ url: WORKFLOWS_SKILL_URL }}. Check it with the t3 workflow CLI, and do not start a run unless I ask.`}\n\n${gt`What it should do:`} `;
    await handleNewThread(scopeProjectRef(project.environmentId, project.id), { prompt });
  };
}

/** The ways to make a workflow: an agent writes it, or the user starts from a commented file. */
export function WorkflowCreateMenu({
  environmentId,
  onTemplate,
}: {
  readonly environmentId: EnvironmentId;
  readonly onTemplate: () => void;
}) {
  const askAgent = useAskAgentForWorkflow(environmentId);
  const canWrite = useAtomValue(
    serverEnvironment.saveWorkflowDefinition.permissionAtom(environmentId),
  );
  return (
    <Menu>
      <MenuTrigger render={<Button size="sm" variant="outline" />}>
        <PlusIcon />
        <T context="make a new workflow">New</T>
      </MenuTrigger>
      <MenuPopup align="end" className="w-72">
        <MenuItem onClick={() => void askAgent()}>
          <BotIcon />
          <WorkflowCreateChoice
            title={<T>Ask an agent to write one</T>}
            detail={<T>Opens a new thread. Say what to automate and send it.</T>}
          />
        </MenuItem>
        <MenuItem disabled={!canWrite} onClick={onTemplate}>
          <FileCode2Icon />
          <WorkflowCreateChoice
            title={<T>Start from a template</T>}
            detail={<T>A file with comments: a payload, an agent step, a question to you.</T>}
          />
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

function WorkflowCreateChoice({
  title,
  detail,
}: {
  readonly title: ReactNode;
  readonly detail: ReactNode;
}) {
  return (
    <span className="flex min-w-0 flex-col py-0.5">
      <span className="font-medium">{title}</span>
      <span className="text-xs text-muted-foreground">{detail}</span>
    </span>
  );
}

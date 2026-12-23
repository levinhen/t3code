import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { designPagePath, designProgress } from "@t3tools/shared/designStudio";
import { readHtmlTweaks } from "@t3tools/shared/htmlTweaks";
import { resolveWorkspaceFilePath } from "@t3tools/shared/path";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { type ComposerThreadTarget, useComposerDraftStore } from "~/composerDraftStore";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { recordBehavior } from "~/state/behaviorLog";
import { useQuietThreadShell } from "~/state/entities";
import { textDirection } from "~/textDirection";
import { buildThreadRouteParams } from "~/threadRoutes";

import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { designHandoffMessage, designTrail } from "./designTrail";
import { useDesignFile, type DesignThread } from "./useDesignThread";

/** Adds the message after any text the user already has there. */
function addToDraft(target: ComposerThreadTarget, message: string) {
  const drafts = useComposerDraftStore.getState();
  const prompt = drafts.getComposerDraft(target)?.prompt.trimEnd() ?? "";
  drafts.setPrompt(target, prompt === "" ? message : `${prompt}\n\n${message}`);
}

/** What the thread that builds the page gets, and which thread that is. It waits there unsent. */
export default function DesignHandoff(props: {
  readonly thread: DesignThread;
  readonly onClose: () => void;
}) {
  const { thread } = props;
  const { design, shell, cwd } = thread;
  const { environmentId } = thread.threadRef;
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const newThread = useNewThreadHandler();
  const originRef =
    design.originThreadId === null ? null : scopeThreadRef(environmentId, design.originThreadId);
  const origin = useQuietThreadShell(originRef);
  const [to, setTo] = useState<"new" | "origin">("new");
  const [opening, setOpening] = useState(false);
  const path = designPagePath(design);
  const file = useDesignFile(thread, path);
  const { phone } = designProgress(design.steps);
  const contents = file.contents ?? "";
  const values = readHtmlTweaks(contents);
  const trail = designTrail(design.steps, m);
  const handOff = async () => {
    const message = designHandoffMessage(
      {
        design,
        title: shell.title,
        file: resolveWorkspaceFilePath(path, cwd),
        contents,
        phone,
      },
      m,
    );
    setOpening(true);
    // First, since opening the other thread takes this page away.
    void thread.record({ _tag: "HandOff" });
    recordBehavior("design.handed_off", { thread: thread.threadRef, data: { to } });
    if (to === "origin" && originRef !== null) {
      addToDraft(originRef, message);
      await navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(originRef),
      });
    } else {
      // Without a worktree of its own the new thread follows the project's defaults.
      const created = await newThread(scopeProjectRef(environmentId, shell.projectId), {
        ...(shell.worktreePath === null
          ? {}
          : { worktreePath: shell.worktreePath, branch: shell.branch, envMode: "worktree" }),
        ...(shell.taskGroupId ? { taskGroupId: shell.taskGroupId } : {}),
      });
      if (created) addToDraft(created.draftId, message);
    }
    setOpening(false);
  };
  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Hand off the design</T>
          </DialogTitle>
          <DialogDescription>
            {to === "new" ? (
              <T>All of this goes into a new thread's composer, for you to change and send.</T>
            ) : (
              <T>All of this goes into that thread's composer, for you to change and send.</T>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <dl className="flex flex-col gap-3 text-sm">
            <div>
              <dt className="text-xs text-muted-foreground">
                <T>Design file</T>
              </dt>
              <dd className="font-mono text-xs wrap-anywhere">
                {path}
                {phone ? (
                  <span className="font-sans text-muted-foreground">
                    {" "}
                    <T>with the phone layout</T>
                  </span>
                ) : null}
              </dd>
            </div>
            {values.length === 0 ? null : (
              <div>
                <dt className="text-xs text-muted-foreground">
                  <T>Values you settled on</T>
                </dt>
                <dd>
                  <ul>
                    {values.map(({ name, label, value }) => (
                      <li key={name} className="flex gap-2">
                        <span className="min-w-0 flex-1 truncate">{label}</span>
                        <span className="tabular-nums">{value}</span>
                      </li>
                    ))}
                  </ul>
                </dd>
              </div>
            )}
            {trail === "" ? null : (
              <div>
                <dt className="text-xs text-muted-foreground">
                  <T>How you got here</T>
                </dt>
                <dd className="wrap-anywhere" dir={textDirection(trail)}>
                  {trail}
                </dd>
              </div>
            )}
          </dl>
          {origin === null ? null : (
            <ToggleGroup
              aria-label={gt`Hand it off to`}
              value={[to]}
              onValueChange={([next]) => {
                if (next === "new" || next === "origin") setTo(next);
              }}
            >
              <Toggle value="new">
                <T>New thread</T>
              </Toggle>
              <Toggle value="origin">
                <T>The thread it came from</T>
              </Toggle>
            </ToggleGroup>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={props.onClose}>
            <T>Change it some more</T>
          </Button>
          <Button
            disabled={file.contents === null || opening || !thread.canOperate}
            onClick={() => void handOff()}
          >
            <T>Start building</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

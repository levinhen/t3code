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
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { ScaledDesignPreview } from "./DesignPreview";
import { designHandoffMessage, designTrail } from "./designTrail";
import { useDesignFile, type DesignThread } from "./useDesignThread";

/** Adds the message after any text the user already has there. */
function addToDraft(target: ComposerThreadTarget, message: string) {
  const drafts = useComposerDraftStore.getState();
  const prompt = drafts.getComposerDraft(target)?.prompt.trimEnd() ?? "";
  drafts.setPrompt(target, prompt === "" ? message : `${prompt}\n\n${message}`);
}

/** Step 4: what the next thread gets, and which thread that is. The message waits there unsent. */
export function DesignHandoff(props: {
  readonly thread: DesignThread;
  readonly onBack: () => void;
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
    <>
      <div className="@container scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto grid max-w-4xl items-start gap-6 p-6 @2xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <div className="flex aspect-4/3 flex-col overflow-hidden rounded-lg border border-border">
            <ScaledDesignPreview thread={thread} path={path} title={shell.title} />
          </div>
          <div className="flex min-w-0 flex-col gap-5 text-sm">
            <dl className="flex flex-col gap-3">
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
            <p className="text-xs text-muted-foreground">
              {to === "new" ? (
                <T>All of this goes into a new thread's composer, for you to change and send.</T>
              ) : (
                <T>All of this goes into that thread's composer, for you to change and send.</T>
              )}
            </p>
          </div>
        </div>
      </div>
      <div className="scrollbar-gutter-both shrink-0 overflow-hidden border-t border-border/60">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center gap-2 px-6 py-2.5">
          <Button
            disabled={file.contents === null || opening || !thread.canOperate}
            onClick={() => void handOff()}
          >
            <T>Start building</T>
          </Button>
          <Button variant="outline" onClick={props.onBack}>
            <T>Change it some more</T>
          </Button>
        </div>
      </div>
    </>
  );
}

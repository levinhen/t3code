import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { designPagePath, designProgress } from "@t3tools/shared/designStudio";
import { readHtmlTweaks } from "@t3tools/shared/htmlTweaks";
import { resolveWorkspaceFilePath } from "@t3tools/shared/path";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { type ReactNode, useState } from "react";

import { type ComposerThreadTarget, useComposerDraftStore } from "~/composerDraftStore";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { recordBehavior } from "~/state/behaviorLog";
import { setDesignConversationShown } from "~/state/designs";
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

/**
 * What goes to the thread that builds a design, and which thread that is. It waits there unsent.
 * `children` lists what the message says.
 */
export function HandoffDialog(props: {
  /** The thread that has the design, whose checkout and group a new thread shares. */
  readonly shell: EnvironmentThreadShell;
  /** An existing thread that could build it instead of a new one. */
  readonly other: { readonly ref: ScopedThreadRef; readonly label: ReactNode } | null;
  /** Null while there is nothing to hand off. */
  readonly message: string | null;
  readonly disabled: boolean;
  readonly onHandOff: () => void;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const { shell, other, message } = props;
  const gt = useGT();
  const navigate = useNavigate();
  const newThread = useNewThreadHandler();
  const [to, setTo] = useState<"new" | "origin">(other === null ? "new" : "origin");
  const [opening, setOpening] = useState(false);
  const sameThread = other !== null && other.ref.threadId === shell.id;
  const handOff = async (text: string) => {
    setOpening(true);
    // First, since opening the other thread takes this page away.
    props.onHandOff();
    recordBehavior("design.handed_off", {
      thread: scopeThreadRef(shell.environmentId, shell.id),
      data: { to },
    });
    if (to === "origin" && other !== null) {
      addToDraft(other.ref, text);
      if (sameThread) {
        setDesignConversationShown(other.ref, true);
      } else {
        await navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(other.ref),
        });
      }
      props.onClose();
    } else {
      // Without a worktree of its own the new thread follows the project's defaults.
      const created = await newThread(scopeProjectRef(shell.environmentId, shell.projectId), {
        ...(shell.worktreePath === null
          ? {}
          : { worktreePath: shell.worktreePath, branch: shell.branch, envMode: "worktree" }),
        ...(shell.taskGroupId ? { taskGroupId: shell.taskGroupId } : {}),
      });
      if (created) addToDraft(created.draftId, text);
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
            {to === "new" || other === null ? (
              <T>All of this goes into a new thread's composer, for you to change and send.</T>
            ) : sameThread ? (
              <T>All of this goes into this thread's composer, for you to change and send.</T>
            ) : (
              <T>All of this goes into that thread's composer, for you to change and send.</T>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {props.children}
          {other === null ? null : (
            <ToggleGroup
              aria-label={gt`Hand it off to`}
              value={[to]}
              onValueChange={([next]) => {
                if (next === "new" || next === "origin") setTo(next);
              }}
            >
              <Toggle value="origin">{other.label}</Toggle>
              <Toggle value="new">
                <T>New thread</T>
              </Toggle>
            </ToggleGroup>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={props.onClose}>
            <T>Change it some more</T>
          </Button>
          <Button
            disabled={message === null || opening || props.disabled}
            onClick={() => message !== null && void handOff(message)}
          >
            <T>Start building</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

/** Hands off a design of one page. */
export default function DesignHandoff(props: {
  readonly thread: DesignThread;
  readonly onClose: () => void;
}) {
  const { thread } = props;
  const { design, shell, cwd } = thread;
  const m = useMessages();
  const originRef =
    design.originThreadId === null
      ? null
      : scopeThreadRef(thread.threadRef.environmentId, design.originThreadId);
  const origin = useQuietThreadShell(originRef);
  const path = designPagePath(design);
  const { contents } = useDesignFile(thread, path);
  const { phone, aside } = designProgress(design.steps);
  const values = readHtmlTweaks(contents ?? "");
  const trail = designTrail(design.steps, m);
  return (
    <HandoffDialog
      shell={shell}
      other={
        originRef !== null && origin !== null
          ? { ref: originRef, label: <T>The thread it came from</T> }
          : {
              ref: thread.threadRef,
              label: <T context="choice: the open thread builds the design itself">This thread</T>,
            }
      }
      message={
        contents === null
          ? null
          : designHandoffMessage(
              {
                design,
                title: design.title ?? shell.title,
                file: resolveWorkspaceFilePath(path, cwd),
                contents,
                phone,
              },
              m,
            )
      }
      disabled={!thread.canOperate}
      onHandOff={() => void thread.record({ _tag: "HandOff" })}
      onClose={props.onClose}
    >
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
          {aside.size === 0 ? null : (
            <dd className="text-xs text-muted-foreground">
              <T>It is told to skip the old drafts</T>
            </dd>
          )}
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
    </HandoffDialog>
  );
}

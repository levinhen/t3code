import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { Design, DesignBoard } from "@t3tools/contracts/designs";
import { designPagePath, designProgress } from "@t3tools/shared/designStudio";
import { readHtmlTweaks } from "@t3tools/shared/htmlTweaks";
import { resolveWorkspaceFilePath } from "@t3tools/shared/path";
import { T, useMessages } from "gt-react";

import { textDirection } from "~/textDirection";

import { projectFilesContentsAtom } from "../files/projectFilesQueryState";
import { HandoffDialog } from "./DesignHandoff";
import { designBoardHandoffMessage, designTrail, designValues } from "./designTrail";

/** Hands off every finished screen of a board as one job. */
export default function DesignBoardHandoff(props: {
  readonly board: DesignBoard;
  readonly designs: ReadonlyArray<Design | null>;
  readonly organizer: EnvironmentThreadShell;
  readonly cwd: string;
  readonly canOperate: boolean;
  readonly onClose: () => void;
}) {
  const { board, designs, organizer, cwd } = props;
  const m = useMessages();
  const paths = board.screens.map(designPagePath);
  const contents = useAtomValue(projectFilesContentsAtom(organizer.environmentId, cwd, paths));
  const screens = board.screens.map((screen, index) => {
    const steps = designs[index]?.steps ?? [];
    const text = contents[index] ?? null;
    const { phone, aside } = designProgress(steps);
    return {
      screen,
      path: paths[index]!,
      made: text !== null,
      phone,
      old: aside.size > 0,
      values: designValues(readHtmlTweaks(text ?? "")),
      trail: designTrail(steps, m),
    };
  });
  const made = screens.filter((one) => one.made);
  return (
    <HandoffDialog
      shell={organizer}
      other={{
        ref: scopeThreadRef(organizer.environmentId, organizer.id),
        label: <T context="choice: the open thread builds the design itself">This thread</T>,
      }}
      message={
        made.length === 0
          ? null
          : designBoardHandoffMessage(
              {
                title: board.title,
                screens: made.map(({ screen, path, phone, old, values, trail }) => ({
                  name: screen.name,
                  purpose: screen.purpose,
                  file: resolveWorkspaceFilePath(path, cwd),
                  phone,
                  values,
                  trail,
                  old,
                })),
              },
              m,
            )
      }
      disabled={!props.canOperate}
      onHandOff={() => {}}
      onClose={props.onClose}
    >
      <ul className="flex flex-col gap-3 text-sm">
        {screens.map(({ screen, path, made, phone, old, values }) => (
          <li key={screen.folder}>
            <p className="font-medium" dir={textDirection(screen.name)}>
              {screen.name}
            </p>
            {made ? (
              <p className="text-xs wrap-anywhere text-muted-foreground">
                <span className="font-mono">{path}</span>
                {phone ? (
                  <>
                    {" "}
                    <T>with the phone layout</T>
                  </>
                ) : null}
                {values === "" ? null : <> · {values}</>}
                {old ? (
                  <>
                    {" · "}
                    <T>It is told to skip the old drafts</T>
                  </>
                ) : null}
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">
                <T>Has no page yet, so it stays out</T>
              </p>
            )}
          </li>
        ))}
      </ul>
    </HandoffDialog>
  );
}

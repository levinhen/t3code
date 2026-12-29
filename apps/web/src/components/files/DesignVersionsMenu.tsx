import { useAtomValue } from "@effect/atom-react";
import { revisionedQuery } from "@t3tools/client-runtime/state/revisionedQuery";
import type { DesignVersionChange, DesignVersionId } from "@t3tools/contracts/designVersions";
import * as Hash from "effect/Hash";
import { AsyncResult } from "effect/reactivity";
import { msg, T, useGT, useMessages } from "gt-react";
import { HistoryIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuTrigger,
} from "~/components/ui/menu";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import type { MessageResolver } from "~/i18n/messages";
import { designVersionEnvironment } from "~/state/designVersions";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";

import { applyDesign } from "./designFile";
import type { FileSaveTarget } from "./fileSaveSessions";

/** The page's saved versions. Reading them saves what the page holds now, once per `revision`. */
export function useDesignVersions(target: FileSaveTarget, revision: string | null) {
  const { environmentId, cwd, relativePath } = target;
  const result = useAtomValue(
    revisionedQuery(
      designVersionEnvironment.versions({ environmentId, input: { cwd, relativePath } }),
      revision,
    ),
  );
  return AsyncResult.getOrElse(result, () => null);
}

function changeLabel(
  change: DesignVersionChange,
  locale: string | undefined,
  m: MessageResolver,
): string {
  switch (change._tag) {
    case "First":
      return m(msg("First version"));
    case "Page":
      return m(msg("Page changed"));
    case "Controls":
      return new Intl.ListFormat(locale).format(change.labels);
    case "Variant":
      return m(msg`Variant ${{ letter: change.variant }}`);
  }
}

/** Lists what the page looked like before each change, and puts the one picked back in the file. */
export function DesignVersionsMenu(props: {
  readonly target: FileSaveTarget;
  readonly contents: string;
  readonly onApplied: () => void;
}) {
  const { target, contents } = props;
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const [applying, setApplying] = useState(false);
  const saved = useDesignVersions(target, String(Hash.string(contents)));
  if (saved === null || saved.versions.length < 2) return null;
  const apply = async (id: DesignVersionId) => {
    if (id === saved.currentId) return;
    setApplying(true);
    const applied = await applyDesign(target, { _tag: "Version", id });
    setApplying(false);
    if (applied) props.onApplied();
  };
  return (
    <Menu>
      <SharedTooltipTrigger
        render={
          <MenuTrigger
            disabled={applying}
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="shrink-0"
                aria-label={gt`Versions`}
              >
                <HistoryIcon className="size-3.5" />
              </Button>
            }
          />
        }
        label={gt`Versions`}
      />
      <MenuPopup align="end" className="w-72">
        <MenuGroup>
          <MenuGroupLabel>
            <T>Versions</T>
          </MenuGroupLabel>
          <MenuRadioGroup
            value={saved.currentId}
            onValueChange={(id: DesignVersionId) => void apply(id)}
          >
            {saved.versions.map(({ id, change, savedAt }) => (
              <MenuRadioItem key={id} value={id} closeOnClick>
                <span className="flex items-center gap-3">
                  <span className="min-w-0 flex-1 wrap-anywhere">
                    {changeLabel(change, locale, m)}
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {formatRelativeTimeLabel(savedAt, m)}
                  </span>
                  <span className="flex w-3.5 shrink-0">
                    <MenuRadioItemIndicator />
                  </span>
                </span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}

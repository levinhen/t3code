import { useGT } from "gt-react";
import { PencilRulerIcon, XIcon } from "lucide-react";
import { use } from "react";

import { textDirection } from "~/textDirection";

import { ComposerBanner } from "../chat/ComposerBanner";
import { ContextChip, ContextChipAction, ContextChipLabel } from "../ContextChip";
import { DesignComposerContext } from "./designComposer";

/** On the composer's top edge in a design page: what sending does to what the user selected. */
export function DesignComposerBanner() {
  const target = use(DesignComposerContext)?.target;
  const gt = useGT();
  if (!target || target.label === null) return null;
  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root density="comfortable">
        <ComposerBanner.Row>
          <ComposerBanner.Icon>
            <PencilRulerIcon />
          </ComposerBanner.Icon>
          <ComposerBanner.Content className="flex-wrap">
            <span>{target.label}</span>
            {target.parts?.map(({ key, name, onRemove }) => (
              <ContextChip key={key} kind="element" className="min-w-0">
                <ContextChipLabel className="max-w-40" dir={textDirection(name)}>
                  {name}
                </ContextChipLabel>
                <ContextChipAction aria-label={gt`Deselect ${{ name }}`} onClick={onRemove}>
                  <XIcon />
                </ContextChipAction>
              </ContextChip>
            ))}
          </ComposerBanner.Content>
          <ComposerBanner.Actions>
            <ComposerBanner.Dismiss
              aria-label={gt`Deselect and send a plain message`}
              onClick={target.onClear}
            />
          </ComposerBanner.Actions>
        </ComposerBanner.Row>
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}

import type { HtmlDesignVariant } from "@t3tools/shared/htmlDesignVariants";
import { T, useGT, Var } from "gt-react";
import { type CSSProperties, type ReactNode, useState } from "react";

import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { observeResize } from "~/lib/observeResize";

import { applyDesign } from "./designFile";
import { useDesignVersions } from "./DesignVersionsMenu";
import type { FileSaveTarget } from "./fileSaveSessions";

/** Wide enough that a page lays out as on a desktop, however narrow its column is. */
const PAGE_WIDTH = 1280;

interface DesignVariantFile extends HtmlDesignVariant {
  readonly path: string;
}

/** A page's variants side by side, for the user to open one or make it the page. */
export function DesignVariants(props: {
  readonly target: FileSaveTarget;
  readonly variants: ReadonlyArray<DesignVariantFile>;
  readonly canWrite: boolean;
  readonly workspaceMutationId: string | null;
  readonly renderPage: (relativePath: string) => ReactNode;
  readonly onOpen: (relativePath: string) => void;
  /** The page now holds the variant the user chose. */
  readonly onChosen: (page: string) => void;
}) {
  const { target, onChosen } = props;
  const [choosing, setChoosing] = useState<string | null>(null);
  const choose = async (variant: DesignVariantFile) => {
    setChoosing(variant.path);
    const applied = await applyDesign(
      { ...target, relativePath: variant.page },
      { _tag: "Variant", relativePath: variant.path },
    );
    setChoosing(null);
    if (applied) onChosen(variant.page);
  };
  return (
    <div className="grid min-h-0 flex-1 auto-rows-[minmax(24rem,1fr)] grid-cols-[repeat(auto-fit,minmax(min(20rem,100%),1fr))] gap-3 overflow-y-auto p-3">
      {props.variants.map((variant) => (
        <VariantCard
          key={variant.path}
          variant={variant}
          target={{ ...target, relativePath: variant.path }}
          workspaceMutationId={props.workspaceMutationId}
          choosing={choosing === variant.path}
          onOpen={() => props.onOpen(variant.path)}
          onChoose={props.canWrite && choosing === null ? () => void choose(variant) : null}
          canWrite={props.canWrite}
        >
          {props.renderPage(variant.path)}
        </VariantCard>
      ))}
    </div>
  );
}

function VariantCard(props: {
  readonly variant: DesignVariantFile;
  readonly target: FileSaveTarget;
  readonly workspaceMutationId: string | null;
  readonly canWrite: boolean;
  readonly choosing: boolean;
  readonly onOpen: () => void;
  readonly onChoose: (() => void) | null;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const { letter } = props.variant;
  // Saves each state the user sees here, so an agent's next edit to it can be undone.
  useDesignVersions(props.target, props.workspaceMutationId);
  return (
    <section
      aria-label={gt`Variant ${{ letter }}`}
      className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-border"
    >
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border/60 pr-1.5 pl-3 text-xs font-medium">
        <span className="min-w-0 flex-1 truncate">
          <T>
            Variant <Var>{letter}</Var>
          </T>
        </span>
        <Button type="button" size="compact" variant="ghost-muted" onClick={props.onOpen}>
          <T>Open</T>
        </Button>
        {props.canWrite ? (
          <Button
            type="button"
            size="compact"
            variant="outline"
            disabled={props.onChoose === null}
            onClick={() => props.onChoose?.()}
          >
            {props.choosing ? <Spinner className="size-3" /> : null}
            <T>Use this one</T>
          </Button>
        ) : null}
      </div>
      <ScaledPage>{props.children}</ScaledPage>
    </section>
  );
}

/** A page laid out at `pageWidth` and shrunk to the space it gets. */
export function ScaledPage(props: { readonly pageWidth?: number; readonly children: ReactNode }) {
  const { pageWidth = PAGE_WIDTH } = props;
  const [width, setWidth] = useState(pageWidth);
  const scale = Math.min(1, width / pageWidth);
  const style: CSSProperties = {
    width: `${100 / scale}%`,
    height: `${100 / scale}%`,
    transform: `scale(${scale})`,
  };
  return (
    <div
      ref={(element) => {
        if (element === null) return;
        return observeResize(element, ([entry]) => {
          if (entry && entry.contentRect.width > 0) setWidth(entry.contentRect.width);
        });
      }}
      className="relative min-h-0 flex-1 overflow-hidden"
    >
      <div className="absolute top-0 left-0 flex origin-top-left flex-col" style={style}>
        {props.children}
      </div>
    </div>
  );
}

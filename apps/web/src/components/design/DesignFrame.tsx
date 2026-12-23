import { useAtomValue } from "@effect/atom-react";
import { type HtmlDraftUpdate, htmlDraftBase, htmlDraftPage } from "@t3tools/shared/htmlDraft";
import type { DesignPageDraft } from "@t3tools/client-runtime/state/designDrafts";
import { T, useGT } from "gt-react";
import { type ReactNode, useState } from "react";

import { observeIntersection } from "~/lib/observeIntersection";
import { cn } from "~/lib/utils";
import { designEnvironment } from "~/state/designs";
import { textDirection } from "~/textDirection";

import { HtmlDraftContext } from "../files/htmlDraftContext";
import { Spinner } from "../ui/spinner";
import type { CanvasFrame } from "./designCanvasLayout";
import { DesignPreview } from "./DesignPreview";
import { useDesignFile, type DesignThread } from "./useDesignThread";

interface DesignFrameProps {
  readonly thread: DesignThread;
  readonly frame: CanvasFrame;
  readonly name: string;
  /** Beside the name; a variant's own title when left out. */
  readonly note?: string | null;
  /** What its agent is doing or needs, in place of the note. */
  readonly status?: ReactNode;
  /** Why there is no page and nobody is making it. */
  readonly empty?: ReactNode;
  readonly selected: boolean;
  /** The page itself takes the pointer. */
  readonly entered: boolean;
  /** An old page loads once it is selected, so a long design does not run every page it ever had. */
  readonly loads: boolean;
  /** Its file is read again by the canvas. */
  readonly followed: boolean;
  readonly onSelect: () => void;
  readonly onEnter: () => void;
}

/** A page on the canvas. It loads once it is in view, and shows what the agent writes as it goes. */
export function DesignFrame(props: DesignFrameProps) {
  const { frame, loads, name } = props;
  const [shown, setShown] = useState(() => typeof IntersectionObserver === "undefined");
  return (
    <section
      ref={
        shown || !loads
          ? undefined
          : (element) => {
              if (element === null) return;
              return observeIntersection(element, (entry) => {
                if (entry.isIntersecting) setShown(true);
              });
            }
      }
      aria-label={name}
      className="pointer-events-auto absolute"
      style={{ left: frame.x, top: frame.y, width: frame.width, height: frame.height }}
    >
      {shown ? (
        <LoadedFrame {...props} />
      ) : (
        <FrameSurface {...props} title={props.note ?? ""}>
          {loads ? null : (
            <FrameMessage>
              <T>Click to show this page</T>
            </FrameMessage>
          )}
        </FrameSurface>
      )}
    </section>
  );
}

/** `<title>` of a page, also of one that is only partly written. */
function pageTitle(html: string): string {
  const element = /<title\b[^>]*>[\s\S]*?<\/title>/i.exec(html)?.[0];
  return element === undefined
    ? ""
    : new DOMParser().parseFromString(element, "text/html").title.replace(/\s+/g, " ").trim();
}

function draftUpdate(draft: DesignPageDraft | null, stays: boolean): HtmlDraftUpdate | null {
  if (draft === null || draft.state === "stopped") return null;
  const done = draft.state === "written";
  const content = { edit: draft.edit, text: draft.text, done };
  const html = htmlDraftPage(content);
  return html === null ? null : { id: draft.id, base: htmlDraftBase(content), html, done, stays };
}

function LoadedFrame(props: DesignFrameProps) {
  const { thread, frame, note } = props;
  const { contents, loading } = useDesignFile(thread, frame.path, !props.followed);
  const draft = useAtomValue(
    designEnvironment.threadDraftsAtom(thread.threadRef),
    (drafts) => drafts[frame.path] ?? null,
  );
  // The user sees what changed on the page they are working on; the others stay where they were.
  const update = draftUpdate(draft, props.selected);
  const title =
    note === undefined
      ? pageTitle(contents ?? (draft?.edit === null ? draft.text : ""))
      : (note ?? "");
  const written = contents !== null || update !== null;
  return (
    <FrameSurface {...props} title={title} disabled={!written}>
      {written ? (
        <HtmlDraftContext value={update}>
          {/* A page the agent gave up on halfway loads again from its file. */}
          <DesignPreview
            key={draft?.stops ?? 0}
            thread={thread}
            path={frame.path}
            title={props.name}
          />
        </HtmlDraftContext>
      ) : (
        <FrameMessage>
          {draft?.state === "writing" ? (
            <>
              <Spinner size="sm" />
              <T>Writing its styles</T>
            </>
          ) : props.empty ? (
            props.empty
          ) : loading || thread.agent.type === "working" ? (
            <Spinner size="md" />
          ) : (
            <T>Not made yet</T>
          )}
        </FrameMessage>
      )}
    </FrameSurface>
  );
}

/** Reads the same at every zoom. */
export function FrameMessage({ children }: { readonly children: ReactNode }) {
  return (
    <div className="absolute inset-0 flex items-center justify-center">
      <div className="flex w-[calc(80%/var(--canvas-inverse))] shrink-0 scale-(--canvas-inverse) items-center justify-center gap-2 text-center text-xs text-pretty text-muted-foreground">
        {children}
      </div>
    </div>
  );
}

function FrameSurface(
  props: DesignFrameProps & {
    readonly title: string;
    /** There is no page yet to select. */
    readonly disabled?: boolean;
    readonly children: ReactNode;
  },
) {
  const { name, title, selected, entered, disabled } = props;
  const gt = useGT();
  return (
    <>
      <CanvasLabel name={name} text={title}>
        {props.status}
      </CanvasLabel>
      <div
        data-selected={selected || undefined}
        className={cn(
          // oxlint-disable-next-line t3code/no-outset-state-indicators -- inside, the framed page would cover it; the canvas clips nothing near it
          "absolute inset-0 flex flex-col overflow-hidden rounded-xl bg-card outline-offset-0 outline-(length:--canvas-line) outline-border",
          !disabled && "hover:outline-primary/50",
          "data-selected:outline-(length:--canvas-ring) data-selected:outline-primary",
        )}
      >
        {props.children}
        {/* A framed page keeps its clicks, so the choice sits over it until the user goes in. */}
        <button
          type="button"
          disabled={disabled}
          aria-pressed={selected}
          aria-label={title === "" ? gt`Select ${{ name }}` : gt`Select ${{ name }}: ${{ title }}`}
          className={cn(
            "absolute inset-0 cursor-pointer rounded-[inherit] disabled:cursor-default outline-none focus-visible:ring-(length:--canvas-ring) focus-visible:ring-ring focus-visible:ring-inset",
            entered && "pointer-events-none",
          )}
          onClick={(event) => (event.detail >= 2 ? props.onEnter() : props.onSelect())}
        />
      </div>
    </>
  );
}

/** What something on the canvas is, above it and readable at every zoom. */
export function CanvasLabel(props: {
  readonly name: ReactNode;
  readonly text: string;
  /** In place of the text. */
  readonly children?: ReactNode;
  /** Above the names of the pages in its row. */
  readonly raised?: boolean;
}) {
  const { name, text, raised } = props;
  return (
    <div
      className={cn(
        "absolute bottom-full left-0 flex items-center max-w-[calc(100%/var(--canvas-inverse))] origin-bottom-left scale-(--canvas-inverse) gap-1.5 text-xs whitespace-nowrap",
        raised ? "pb-7" : "pb-1.5",
      )}
    >
      <span className="shrink-0 font-semibold">{name}</span>
      {props.children ?? (
        <span className="min-w-0 truncate text-muted-foreground" dir={textDirection(text)}>
          {text}
        </span>
      )}
    </div>
  );
}

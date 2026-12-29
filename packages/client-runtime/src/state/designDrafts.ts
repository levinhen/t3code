import type { DesignDraftEvent } from "@t3tools/contracts/designs";
import type { HtmlDraft } from "@t3tools/shared/htmlDraft";

export interface DesignPageDraft {
  readonly id: string;
  readonly edit: HtmlDraft["edit"];
  readonly text: string;
  /** `stopped`: the agent gave up partway, so what the page shows of it must go again. */
  readonly state: "writing" | "written" | "stopped";
  /** How often that happened to this page. */
  readonly stops: number;
}

/** What the agent wrote last into each page, by path. */
export type DesignPageDrafts = Readonly<Record<string, DesignPageDraft>>;

export const NO_DESIGN_DRAFTS: DesignPageDrafts = {};

const stop = (draft: DesignPageDraft): DesignPageDraft => ({
  ...draft,
  state: "stopped",
  stops: draft.stops + 1,
});

export function reduceDesignDrafts(
  drafts: DesignPageDrafts,
  event: DesignDraftEvent,
): DesignPageDrafts {
  switch (event._tag) {
    case "Reset":
      return Object.fromEntries(
        Object.entries(drafts).map(([path, draft]) => [
          path,
          draft.state === "writing" ? stop(draft) : draft,
        ]),
      );
    case "Start":
      return {
        ...drafts,
        [event.path]: {
          id: event.id,
          edit: event.edit,
          text: event.text,
          state: "writing",
          stops: drafts[event.path]?.stops ?? 0,
        },
      };
    case "Text":
    case "End": {
      const found = Object.entries(drafts).find(([, { id }]) => id === event.id);
      if (found === undefined) return drafts;
      const [path, draft] = found;
      const next: DesignPageDraft =
        event._tag === "Text"
          ? { ...draft, text: draft.text + event.text }
          : event.written
            ? { ...draft, state: "written" }
            : stop(draft);
      return { ...drafts, [path]: next };
    }
  }
}

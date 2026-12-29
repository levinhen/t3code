import type { ThreadContextRecord } from "@t3tools/contracts/composerContext";
import type { DesignRequest } from "@t3tools/shared/designStudio";
import { createContext } from "react";

/** A message for a design step, made from what the user wrote. */
export interface DesignTurn {
  readonly text: string;
  /** Runs once the message is on its way. */
  readonly onSent: () => void;
}

/** A send from the design page's composer. */
export interface DesignSubmission {
  /** Leads the text, so the message goes to that screen's sub; null for the thread's own agent. */
  readonly to: ThreadContextRecord | null;
  /** Null when the step could not start and nothing should be sent. */
  readonly prepare: (words: string) => Promise<DesignTurn | null>;
}

/** What the composer's words are about, so sending them does something to the page. */
export interface DesignTarget {
  /** Null while its agent is busy: words then reach that agent as they are. */
  readonly request: DesignRequest | null;
  /** What sending does, such as "Sending changes A". Null when that goes without saying. */
  readonly label: string | null;
  /** Several parts, each with its own way out. */
  readonly parts?: ReadonlyArray<{
    readonly key: string;
    readonly name: string;
    readonly onRemove: () => void;
  }>;
  /** Back to a plain message. */
  readonly onClear: () => void;
}

/** The design page around a chat: the chat's composer is the page's one input. */
export interface DesignComposer {
  /** Null while words are a plain message to the agent. */
  readonly target: DesignTarget | null;
  readonly placeholder: string | null;
  /** Called as `draft` is sent. Null for a plain message to the thread's own agent. */
  readonly begin: (draft: string) => DesignSubmission | null;
}

export const DesignComposerContext = createContext<DesignComposer | null>(null);

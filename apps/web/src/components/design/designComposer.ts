import type { DesignRequest } from "@t3tools/shared/designStudio";
import { createContext } from "react";

/** A message for a design step, made from what the user wrote. */
export interface DesignTurn {
  readonly text: string;
  /** Runs once the message is on its way. */
  readonly onSent: () => void;
}

/** What the composer's words are about, so sending them does something to the page. */
export interface DesignTarget {
  readonly request: DesignRequest;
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
  /**
   * Called as a send starts. Returns what turns the text into the step's message, or null for a
   * plain one. That resolves to null when the step could not start and nothing should be sent.
   */
  readonly beginTurn: () => ((words: string) => Promise<DesignTurn | null>) | null;
}

export const DesignComposerContext = createContext<DesignComposer | null>(null);

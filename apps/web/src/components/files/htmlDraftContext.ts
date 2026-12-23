import type { HtmlDraftUpdate } from "@t3tools/shared/htmlDraft";
import { createContext } from "react";

/** What an agent is writing into the HTML page shown, for its preview to show without a reload. */
export const HtmlDraftContext = createContext<HtmlDraftUpdate | null>(null);

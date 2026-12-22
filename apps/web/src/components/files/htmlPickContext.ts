import type { HtmlPick, HtmlPickState } from "@t3tools/shared/htmlPick";
import { createContext } from "react";

export interface HtmlPicker extends HtmlPickState {
  readonly onPick: (element: HtmlPick) => void;
}

/** Lets the user select elements in an HTML file's preview; null where nothing asks for them. */
export const HtmlPickContext = createContext<HtmlPicker | null>(null);

import type { HtmlTweakValues } from "@t3tools/shared/htmlTweaks";
import { createContext } from "react";

/** The tweak values an HTML file's preview should show, ahead of the page the frame loaded. */
export const HtmlTweakValuesContext = createContext<HtmlTweakValues | null>(null);

import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import type { BrowserProfile } from "./browserProfile.ts";

/** Tabs on this profile run in the user's own Chrome through the T3 extension. */
export const CHROME_BROWSER_PROFILE_ID = "chrome";
export const CHROME_BROWSER_PROFILE: BrowserProfile = {
  id: CHROME_BROWSER_PROFILE_ID,
  name: "Chrome",
  kind: "persistent",
};
export const isChromeBrowserProfileId = (id: string | undefined): boolean =>
  id === CHROME_BROWSER_PROFILE_ID;

export const CHROME_HOST_ROUTE = "/api/chrome-host/ws";

const TabKey = {
  threadId: TrimmedNonEmptyString,
  tabId: TrimmedNonEmptyString,
};

/** The agent window a tab opens in: one per task group, else per project and model. */
export const ChromeHostWindow = Schema.Struct({
  key: TrimmedNonEmptyString,
  name: Schema.String,
});
export type ChromeHostWindow = typeof ChromeHostWindow.Type;

export const ChromeHostDetachReason = Schema.Literals(["canceled", "closed", "other"]);
export type ChromeHostDetachReason = typeof ChromeHostDetachReason.Type;

/** Sent by the extension. */
export const ChromeHostEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("attached"), ...TabKey }),
  Schema.Struct({ type: Schema.Literal("openFailed"), ...TabKey, message: Schema.String }),
  /** Its debugger let go; `canceled` is the user's Cancel on Chrome's debugging bar. */
  Schema.Struct({ type: Schema.Literal("detached"), ...TabKey, reason: ChromeHostDetachReason }),
  /** The user closed the tab or its window. */
  Schema.Struct({ type: Schema.Literal("closed"), ...TabKey }),
  Schema.Struct({ type: Schema.Literal("cdp"), ...TabKey, message: Schema.String }),
  /** On connect: the tabs the extension still holds, so the server can close those it no longer knows. */
  Schema.Struct({ type: Schema.Literal("tabs"), tabs: Schema.Array(Schema.Struct(TabKey)) }),
  Schema.Struct({ type: Schema.Literal("ping") }),
]);
export type ChromeHostEvent = typeof ChromeHostEvent.Type;

/** Sent to the extension. */
export const ChromeHostCommand = Schema.Union([
  /** Opens the tab in its agent window if needed, then attaches its debugger. */
  Schema.Struct({
    type: Schema.Literal("open"),
    ...TabKey,
    url: Schema.String,
    window: ChromeHostWindow,
  }),
  Schema.Struct({ type: Schema.Literal("cdp"), ...TabKey, message: Schema.String }),
  /** Detaches the debugger and keeps the tab. */
  Schema.Struct({ type: Schema.Literal("release"), ...TabKey }),
  Schema.Struct({ type: Schema.Literal("close"), ...TabKey }),
  /** Moves the tab into the user's own window and stops managing it; answered with `closed`. */
  Schema.Struct({ type: Schema.Literal("handoff"), ...TabKey }),
  Schema.Struct({
    type: Schema.Literal("pointer"),
    ...TabKey,
    phase: Schema.Literals(["move", "click"]),
    x: Schema.Finite,
    y: Schema.Finite,
  }),
  /** A fixed page size from `preview_resize`; null follows the window again. */
  Schema.Struct({
    type: Schema.Literal("viewport"),
    ...TabKey,
    size: Schema.NullOr(Schema.Struct({ width: Schema.Finite, height: Schema.Finite })),
  }),
  Schema.Struct({ type: Schema.Literal("pong") }),
]);
export type ChromeHostCommand = typeof ChromeHostCommand.Type;

/** The server browser's page channel: desktop webviews, plus Chrome-profile tabs in the user's Chrome. */
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { isChromeBrowserProfileId } from "@t3tools/contracts/chromeHost";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ChromeBrowserChannel from "./ChromeBrowserChannel.ts";
import * as DesktopBrowserChannel from "./DesktopBrowserChannel.ts";
import * as PreviewManager from "./Manager.ts";

const keyOf = ({ threadId, tabId }: DesktopBrowserChannel.DesktopTabKey) =>
  `${threadId}\u0000${tabId}`;

const make = Effect.gen(function* () {
  const desktop = Context.get(
    yield* Layer.build(DesktopBrowserChannel.layer),
    DesktopBrowserChannel.DesktopBrowserChannel,
  );
  const chrome = yield* ChromeBrowserChannel.ChromeBrowserChannel;
  const manager = yield* PreviewManager.PreviewManager;
  // A tab's profile is fixed at open, so a tab found on Chrome stays there.
  const chromeTabs = new Set<string>();
  const onChrome = (key: DesktopBrowserChannel.DesktopTabKey) => chromeTabs.has(keyOf(key));
  const checkChrome = Effect.fn("ForkBrowserChannel.checkChrome")(function* (
    key: DesktopBrowserChannel.DesktopTabKey,
  ) {
    if (onChrome(key)) return true;
    // The browser's `opened` subscriber asks while `open` is still publishing, before the
    // manager stores the tab, so give the opening fiber a chance to finish.
    for (let attempt = 0; attempt < 100; attempt++) {
      const { sessions } = yield* manager.list({ threadId: ThreadId.make(key.threadId) });
      const session = sessions.find((candidate) => candidate.tabId === key.tabId);
      if (session) {
        const found = isChromeBrowserProfileId(session.profileId);
        if (found) chromeTabs.add(keyOf(key));
        return found;
      }
      yield* Effect.yieldNow;
    }
    return false;
  });
  yield* manager.registerBeforeClose((snapshots) =>
    Effect.sync(() => {
      for (const snapshot of snapshots) chromeTabs.delete(keyOf(snapshot));
    }),
  );

  return DesktopBrowserChannel.DesktopBrowserChannel.of({
    // Read on each tab open, so a server without a desktop still tries Chrome once it connects.
    get available() {
      return desktop.available || chrome.connected();
    },
    awaitAttached: Effect.fn("ForkBrowserChannel.awaitAttached")(function* (key, timeout) {
      if (yield* checkChrome(key)) return yield* chrome.awaitAttached(key, timeout);
      return desktop.available ? yield* desktop.awaitAttached(key, timeout) : false;
    }),
    detached: Stream.merge(desktop.detached, chrome.detached),
    attached: desktop.attached,
    isAttached: Effect.fn("ForkBrowserChannel.isAttached")(function* (key) {
      return (yield* checkChrome(key)) ? chrome.isAttached(key) : yield* desktop.isAttached(key);
    }),
    isShown: (key) => !onChrome(key) && desktop.isShown(key),
    isRecording: (key) => !onChrome(key) && desktop.isRecording(key),
    awaitShown: Effect.fn("ForkBrowserChannel.awaitShown")(function* (key, timeout) {
      return onChrome(key) ? false : yield* desktop.awaitShown(key, timeout);
    }),
    loadFailure: (key) => (onChrome(key) ? undefined : desktop.loadFailure(key)),
    endpoint: Effect.fn("ForkBrowserChannel.endpoint")(function* (key) {
      return yield* onChrome(key) ? chrome.endpoint(key) : desktop.endpoint(key);
    }),
    pointer: Effect.fn("ForkBrowserChannel.pointer")(function* (key, pointer) {
      yield* onChrome(key) ? chrome.pointer(key, pointer) : desktop.pointer(key, pointer);
    }),
    viewerSize: Effect.fn("ForkBrowserChannel.viewerSize")(function* (key, size) {
      if (!onChrome(key)) yield* desktop.viewerSize(key, size);
    }),
    turn: Effect.fn("ForkBrowserChannel.turn")(function* (threadId, active) {
      yield* desktop.turn(threadId, active);
      yield* chrome.turn(threadId, active);
    }),
  });
});

export const layer = Layer.effect(DesktopBrowserChannel.DesktopBrowserChannel, make);
export const layerLive = layer.pipe(Layer.provide(ChromeBrowserChannel.layerLive));

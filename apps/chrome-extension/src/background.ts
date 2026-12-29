import type { ChromeHostCommand, ChromeHostEvent, ChromeHostWindow } from "@t3tools/contracts/chromeHost";

import {
  createCdpRelayConnection,
  type CdpRelayConnection,
  type CdpRelayTarget,
} from "../../desktop/src/preview/CdpRelay.ts";
import {
  AuthRejectedError,
  clearAuth,
  loadAuth,
  mintSocketUrl,
  pair,
  parsePairingLink,
  renewIfDue,
} from "./auth.ts";
import { drawAgentCursor, hideAgentCursor, removeAgentCursor } from "./cursor.ts";
import type { ExtensionRequest, ExtensionStatus } from "./messages.ts";
import {
  type AgentWindow,
  groupColor,
  groupTitle,
  nextWindowNumber,
  placement,
} from "./windows.ts";

/** Mirrors CHROME_HOST_ROUTE in @t3tools/contracts, whose runtime the worker does not bundle. */
const CHROME_HOST_ROUTE = "/api/chrome-host/ws";
// WebSocket traffic keeps an extension service worker alive; 20s stays inside its 30s idle limit.
const HEARTBEAT_MS = 20_000;
const MAX_RETRY_MS = 30_000;
const STATE_KEY = "state";

interface PreviewKey {
  readonly threadId: string;
  readonly tabId: string;
}
interface TabEntry {
  readonly tabId: number;
  readonly windowKey: string;
}
/** Lives in session storage: it outlives the worker, not the browser. */
interface State {
  windows: Record<string, AgentWindow>;
  tabs: Record<string, TabEntry>;
}
interface Attachment {
  readonly tabId: number;
  readonly relay: CdpRelayConnection;
  cursorWorld: Promise<number> | null;
  cursorAt: { x: number; y: number } | null;
  cursorArrival: Promise<void>;
}

const keyOf = ({ threadId, tabId }: PreviewKey) => `${threadId}\u0000${tabId}`;
const keyFrom = (key: string): PreviewKey => {
  const [threadId = "", tabId = ""] = key.split("\u0000");
  return { threadId, tabId };
};
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const settle = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

let state: State = { windows: {}, tabs: {} };
const ready = chrome.storage.session.get(STATE_KEY).then((stored) => {
  state = (stored[STATE_KEY] as State | undefined) ?? state;
});
const save = () => chrome.storage.session.set({ [STATE_KEY]: state });

const attachments = new Map<string, Attachment>();
const tabInfo = new Map<number, { url: string; title: string }>();
let socket: WebSocket | null = null;
let connecting: Promise<void> | null = null;
let status: ExtensionStatus = { state: "unpaired" };
let retryDelay = 1000;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
/** Window and tab changes run one at a time so two opens never race for a window. */
let changes = Promise.resolve();

const queueChange = (run: () => Promise<void>) => {
  changes = changes.then(run).catch(() => {});
};

function send(event: ChromeHostEvent) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(event));
}

const attachmentForTab = (tabId: number) =>
  [...attachments].find(([, attachment]) => attachment.tabId === tabId);

// Chrome keeps running the old worker until it reloads the unpacked folder.

const readBuild = () =>
  fetch(chrome.runtime.getURL("build.json"), { cache: "no-store" })
    .then((response) => response.json() as Promise<{ build: string }>)
    .then((value) => value.build)
    .catch(() => "");
const bootBuild = readBuild();

async function reloadIfRebuilt() {
  const [loaded, onDisk] = await Promise.all([bootBuild, readBuild()]);
  if (loaded && onDisk && loaded !== onDisk) chrome.runtime.reload();
}

function scheduleRetry() {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => void connect(), retryDelay);
  retryDelay = Math.min(retryDelay * 2, MAX_RETRY_MS);
}

function connect(): Promise<void> {
  connecting ??= openSocket().finally(() => {
    connecting = null;
  });
  return connecting;
}

async function openSocket() {
  clearTimeout(retryTimer);
  if (socket) return;
  const stored = await loadAuth();
  if (!stored) {
    status = { state: "unpaired" };
    return;
  }
  status = { state: "connecting", origin: stored.origin };
  let url: string;
  try {
    url = await mintSocketUrl(await renewIfDue(stored), CHROME_HOST_ROUTE);
  } catch (error) {
    status = { state: "error", origin: stored.origin, message: messageOf(error) };
    if (!(error instanceof AuthRejectedError)) scheduleRetry();
    return;
  }
  const next = new WebSocket(url);
  socket = next;
  next.onopen = () => {
    retryDelay = 1000;
    status = { state: "connected", origin: stored.origin };
    void reportTabs();
    void reloadIfRebuilt();
  };
  next.onmessage = (message) => void handle(JSON.parse(String(message.data)) as ChromeHostCommand);
  next.onclose = () => {
    if (socket !== next) return;
    socket = null;
    releaseAll();
    if (status.state === "unpaired") return;
    if (status.state !== "error") status = { state: "connecting", origin: stored.origin };
    scheduleRetry();
  };
}

function disconnect() {
  status = { state: "unpaired" };
  const current = socket;
  socket = null;
  current?.close();
  releaseAll();
}

/** Without the server nothing drives these tabs, so the debugging bar goes away. */
function releaseAll() {
  for (const [key, attachment] of attachments) {
    dropAttachment(key);
    void detach(attachment);
  }
}

function dropAttachment(key: string) {
  attachments.delete(key);
  const windowKey = state.tabs[key]?.windowKey;
  if (windowKey !== undefined) queueChange(() => ungroupIfIdle(windowKey));
}

/**
 * An agent window stays grouped only while an agent drives one of its tabs: Chrome deletes a
 * group its last tab leaves, but keeps one that closes with its window on the bookmarks bar.
 */
async function ungroupIfIdle(windowKey: string) {
  const window = state.windows[windowKey];
  if (!window || window.groupId === chrome.tabGroups.TAB_GROUP_ID_NONE) return;
  for (const key of attachments.keys()) if (state.tabs[key]?.windowKey === windowKey) return;
  const grouped = await chrome.tabs.query({ groupId: window.groupId }).catch(() => []);
  const tabIds = grouped.flatMap((tab) => (tab.id === undefined ? [] : [tab.id]));
  if (tabIds.length > 0) await chrome.tabs.ungroup(tabIds).catch(() => {});
}

async function handle(command: ChromeHostCommand) {
  await ready;
  switch (command.type) {
    case "pong":
      return;
    case "cdp":
      attachments.get(keyOf(command))?.relay.receive(command.message);
      return;
    case "pointer":
      return pointer(keyOf(command), command.x, command.y, command.phase === "click");
    case "viewport":
      return viewport(keyOf(command), command.size);
    case "open":
      return queueChange(() => open(keyOf(command), command.window, command.url));
    case "release":
      return queueChange(() => release(keyOf(command)));
    case "close":
      return queueChange(() => close(keyOf(command)));
    case "handoff":
      return queueChange(() => handoff(keyOf(command)));
  }
}

/** A restarted server has forgotten these tabs; it answers with `close` for each it no longer knows. */
async function reportTabs() {
  await ready;
  const tabs = Object.keys(state.tabs).map(keyFrom);
  if (tabs.length > 0) send({ type: "tabs", tabs });
}

async function open(key: string, target: ChromeHostWindow, url: string) {
  const preview = keyFrom(key);
  try {
    const tabId = await ensureTab(key, target, url);
    await attach(key, tabId);
    await groupTab(target.key, tabId).catch(() => {});
    send({ type: "attached", ...preview });
  } catch (error) {
    send({ type: "openFailed", ...preview, message: messageOf(error) });
  }
}

async function liveWindow(windowKey: string): Promise<AgentWindow | null> {
  const known = state.windows[windowKey];
  if (!known) return null;
  if (await chrome.windows.get(known.windowId).catch(() => null)) return known;
  delete state.windows[windowKey];
  return null;
}

async function labelTab(tabId: number, windowId: number, number: number, name: string) {
  const groupId = await chrome.tabs.group({ tabIds: tabId, createProperties: { windowId } });
  await chrome.tabGroups.update(groupId, {
    title: groupTitle(number, name),
    color: groupColor(number),
  });
  return groupId;
}

async function ensureTab(key: string, target: ChromeHostWindow, url: string): Promise<number> {
  const existing = state.tabs[key];
  if (existing && (await chrome.tabs.get(existing.tabId).catch(() => null))) return existing.tabId;
  const known = await liveWindow(target.key);
  let tabId: number;
  if (!known) {
    const number = nextWindowNumber(Object.values(state.windows).map((window) => window.number));
    // Never focused: only the user brings an agent window forward.
    const created = await chrome.windows.create({ url, focused: false, ...(await placement()) });
    const createdTab = created.tabs?.[0]?.id;
    if (created.id === undefined || createdTab === undefined)
      throw new Error("Chrome did not open the agent window.");
    tabId = createdTab;
    state.windows[target.key] = {
      windowId: created.id,
      groupId: chrome.tabGroups.TAB_GROUP_ID_NONE,
      number,
      name: target.name,
    };
  } else {
    // A tab created active raises its window; one shown after creation does not.
    const created = await chrome.tabs.create({ windowId: known.windowId, url, active: false });
    if (created.id === undefined) throw new Error("Chrome did not open the tab.");
    tabId = created.id;
    await chrome.tabs.update(tabId, { active: true });
  }
  state.tabs[key] = { tabId, windowKey: target.key };
  await save();
  return tabId;
}

async function groupTab(windowKey: string, tabId: number) {
  const window = state.windows[windowKey];
  if (!window) return;
  const { groupId: current } = await chrome.tabs.get(tabId);
  if (current !== chrome.tabGroups.TAB_GROUP_ID_NONE && current === window.groupId) return;
  try {
    await chrome.tabs.group({ groupId: window.groupId, tabIds: tabId });
  } catch {
    // No group yet, or it went away when its tabs were ungrouped.
    const groupId = await labelTab(tabId, window.windowId, window.number, window.name);
    state.windows[windowKey] = { ...window, groupId };
    await save();
  }
}

function relayTarget(tabId: number, current: () => Attachment): CdpRelayTarget {
  // Streamed viewers in T3 each own a session; the tab's one screencast runs while any watches.
  const screencasts = new Set<string>();
  const ownerKey = (owner: string | undefined) => owner ?? "";
  return {
    send: async (method, params, sessionId, owner, received) => {
      // chrome.debugger has no download control; downloads land where Chrome puts them.
      if (method === "Page.setDownloadBehavior") return {};
      if (sessionId === undefined && method === "Page.startScreencast")
        screencasts.add(ownerKey(owner));
      if (sessionId === undefined && method === "Page.stopScreencast") {
        screencasts.delete(ownerKey(owner));
        if (screencasts.size > 0) return {};
      }
      // The agent's input lands when its cursor does, not while the cursor is still on the way.
      if (sessionId === undefined && method === "Input.dispatchMouseEvent")
        await current().cursorArrival;
      const command = () =>
        chrome.debugger.sendCommand(
          sessionId === undefined ? { tabId } : { tabId, sessionId },
          method,
          params,
        );
      const result =
        sessionId === undefined && method === "Page.captureScreenshot"
          ? await withoutCursor(current(), command)
          : await command();
      received?.();
      return result ?? {};
    },
    sessionDetached: (owner) => {
      if (!screencasts.delete(owner) || screencasts.size > 0) return;
      void chrome.debugger.sendCommand({ tabId }, "Page.stopScreencast").catch(() => {});
    },
    receivesScreencast: (owner) => screencasts.has(ownerKey(owner)),
    ackScreencastFrame: (frameId) =>
      void chrome.debugger
        .sendCommand({ tabId }, "Page.screencastFrameAck", { sessionId: frameId })
        .catch(() => {}),
    targetId: async () =>
      (await chrome.debugger.getTargets()).find((target) => target.tabId === tabId)?.id ?? "",
    url: () => tabInfo.get(tabId)?.url ?? "",
    title: () => tabInfo.get(tabId)?.title ?? "",
    userAgent: () => navigator.userAgent,
    setDownloadDirectory: () => {},
  };
}

async function attach(key: string, tabId: number) {
  attachments.delete(key);
  try {
    await chrome.debugger.attach({ tabId }, "1.3");
  } catch (error) {
    if (!/already attached/i.test(messageOf(error))) throw error;
  }
  // Keeps a covered or minimized window rendering and taking input without focusing it.
  await chrome.debugger.sendCommand({ tabId }, "Emulation.setFocusEmulationEnabled", {
    enabled: true,
  });
  const tab = await chrome.tabs.get(tabId);
  tabInfo.set(tabId, { url: tab.url ?? "", title: tab.title ?? "" });
  const preview = keyFrom(key);
  const attachment: Attachment = {
    tabId,
    cursorWorld: null,
    cursorAt: null,
    cursorArrival: Promise.resolve(),
    relay: createCdpRelayConnection(
      relayTarget(tabId, () => attachment),
      (message) => send({ type: "cdp", ...preview, message }),
      () => {
        if (attachments.get(key) !== attachment) return;
        dropAttachment(key);
        void detach(attachment);
        send({ type: "detached", ...preview, reason: "other" });
      },
    ),
  };
  attachments.set(key, attachment);
}

async function release(key: string) {
  const attachment = attachments.get(key);
  if (!attachment) return;
  dropAttachment(key);
  await detach(attachment);
}

/** Takes the cursor off the page while the debugger can still reach it. */
async function detach(attachment: Attachment) {
  await inCursorWorld(attachment, `(${removeAgentCursor.toString()})()`);
  await chrome.debugger.detach({ tabId: attachment.tabId }).catch(() => {});
}

/** Agents read their screenshots, and the cursor's glow would cover what they look at. */
async function withoutCursor<T>(attachment: Attachment, run: () => Promise<T>) {
  if (!attachment.cursorWorld) return run();
  await inCursorWorld(attachment, `(${hideAgentCursor.toString()})(true)`);
  try {
    return await run();
  } finally {
    void inCursorWorld(attachment, `(${hideAgentCursor.toString()})(false)`);
  }
}

/** Capped, since a page showing an alert answers no evaluation until it closes. */
async function inCursorWorld({ tabId, cursorWorld }: Attachment, expression: string) {
  if (!cursorWorld) return;
  await Promise.race([
    cursorWorld
      .then((contextId) =>
        chrome.debugger.sendCommand({ tabId }, "Runtime.evaluate", { contextId, expression }),
      )
      .catch(() => {}),
    settle(500),
  ]);
}

async function close(key: string) {
  await release(key);
  const entry = state.tabs[key];
  if (!entry) return;
  delete state.tabs[key];
  await save();
  // Out of the group first, so closing a window's last tab does not save its group.
  await chrome.tabs.ungroup(entry.tabId).catch(() => {});
  await chrome.tabs.remove(entry.tabId).catch(() => {});
}

/** The user's own window: the one they last used, else any window that is not an agent's. */
async function mainWindow() {
  const agentWindows = new Set(Object.values(state.windows).map((window) => window.windowId));
  const last = await chrome.windows.getLastFocused({ windowTypes: ["normal"] }).catch(() => null);
  if (last?.id !== undefined && !agentWindows.has(last.id)) return last.id;
  const all = await chrome.windows.getAll({ windowTypes: ["normal"] }).catch(() => []);
  return all.find((window) => window.id !== undefined && !agentWindows.has(window.id))?.id;
}

/** The tab joins the user's own window, unfocused and in the background, and the agent lets go of it. */
async function handoff(key: string) {
  const entry = state.tabs[key];
  if (!entry) return;
  await release(key);
  delete state.tabs[key];
  await save();
  await chrome.tabs.ungroup(entry.tabId).catch(() => {});
  const windowId = await mainWindow();
  await (
    windowId === undefined
      ? chrome.windows.create({ tabId: entry.tabId, focused: false })
      : chrome.tabs.move(entry.tabId, { windowId, index: -1 })
  ).catch(() => {});
  send({ type: "closed", ...keyFrom(key) });
}

/** Lays the page out at a fixed size inside the window; the override ends with the debugger. */
async function viewport(key: string, size: { width: number; height: number } | null) {
  const attachment = attachments.get(key);
  if (!attachment) return;
  const target = { tabId: attachment.tabId };
  await (
    size
      ? chrome.debugger.sendCommand(target, "Emulation.setDeviceMetricsOverride", {
          ...size,
          deviceScaleFactor: 0,
          mobile: false,
        })
      : chrome.debugger.sendCommand(target, "Emulation.clearDeviceMetricsOverride")
  ).catch(() => {});
}

async function pointer(key: string, x: number, y: number, click: boolean) {
  const attachment = attachments.get(key);
  if (!attachment) return;
  attachment.cursorAt = { x, y };
  // Capped, so a page that never answers cannot hold the agent's input.
  const arrival = Promise.race([
    drawCursor(attachment, x, y, click).then((wait) => settle(Math.min(wait, 1000))),
    settle(1000),
  ]);
  attachment.cursorArrival = arrival;
  await arrival;
}

/** Resolves to the milliseconds left until the drawn cursor reaches the point. */
async function drawCursor(attachment: Attachment, x: number, y: number, click: boolean) {
  const { tabId } = attachment;
  const draw = async () => {
    // Shared, so draws racing after a navigation never make two worlds and two cursors.
    attachment.cursorWorld ??= createCursorWorld(tabId);
    const { result } = (await chrome.debugger.sendCommand({ tabId }, "Runtime.evaluate", {
      contextId: await attachment.cursorWorld,
      expression: `(${drawAgentCursor.toString()})(${x}, ${y}, ${click})`,
      returnByValue: true,
    })) as { result?: { value?: unknown } };
    return typeof result?.value === "number" ? result.value : 0;
  };
  try {
    return await draw();
  } catch {
    // A navigation destroys the world; the next document gets a new one.
    attachment.cursorWorld = null;
    return draw().catch(() => 0);
  }
}

async function createCursorWorld(tabId: number) {
  const { frameTree } = (await chrome.debugger.sendCommand({ tabId }, "Page.getFrameTree")) as {
    frameTree: { frame: { id: string } };
  };
  const { executionContextId } = (await chrome.debugger.sendCommand(
    { tabId },
    "Page.createIsolatedWorld",
    { frameId: frameTree.frame.id, worldName: "t3-agent-cursor" },
  )) as { executionContextId: number };
  return executionContextId;
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (source.tabId === undefined) return;
  const found = attachmentForTab(source.tabId);
  if (!found) return;
  const attachment = found[1];
  if (source.sessionId === undefined) {
    if (method === "Runtime.executionContextsCleared") attachment.cursorWorld = null;
    // A new document starts without the cursor, so it goes back where the agent left it.
    if (method === "Page.domContentEventFired" && attachment.cursorAt)
      void drawCursor(attachment, attachment.cursorAt.x, attachment.cursorAt.y, false);
  }
  attachment.relay.event(method, params, source.sessionId);
});

chrome.debugger.onDetach.addListener((source, reason) => {
  if (source.tabId === undefined) return;
  const found = attachmentForTab(source.tabId);
  if (!found) return;
  dropAttachment(found[0]);
  // A closed tab is reported by tabs.onRemoved.
  if (reason === "target_closed") return;
  send({
    type: "detached",
    ...keyFrom(found[0]),
    reason: reason === "canceled_by_user" ? "canceled" : "other",
  });
});

chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (!tabInfo.has(tabId)) return;
  tabInfo.set(tabId, { url: tab.url ?? change.url ?? "", title: tab.title ?? change.title ?? "" });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabInfo.delete(tabId);
  void ready.then(async () => {
    const key = Object.entries(state.tabs).find(([, entry]) => entry.tabId === tabId)?.[0];
    if (!key) return;
    dropAttachment(key);
    delete state.tabs[key];
    await save();
    send({ type: "closed", ...keyFrom(key) });
  });
});

chrome.windows.onRemoved.addListener((windowId) => {
  void ready.then(async () => {
    const entry = Object.entries(state.windows).find(([, window]) => window.windowId === windowId);
    if (!entry) return;
    delete state.windows[entry[0]];
    await save();
  });
});

/** Renewing keeps the session alive even while one socket stays open for weeks. */
async function keepPaired() {
  const stored = await loadAuth();
  if (!stored || !socket) return;
  await renewIfDue(stored).catch((error: unknown) => {
    if (error instanceof AuthRejectedError) {
      status = { state: "error", origin: stored.origin, message: messageOf(error) };
    }
  });
}

async function answer(request: ExtensionRequest): Promise<ExtensionStatus> {
  if (request.type === "pair") {
    const link = parsePairingLink(request.link);
    if (!link) return { state: "error", message: "invalid-link" };
    disconnect();
    try {
      await pair(link.origin, link.credential);
    } catch (error) {
      return { state: "error", origin: link.origin, message: messageOf(error) };
    }
    retryDelay = 1000;
    await connect();
  } else if (request.type === "disconnect") {
    disconnect();
    await clearAuth();
  }
  await ready;
  return {
    ...status,
    windows: Object.values(state.windows).map((window) => groupTitle(window.number, window.name)),
  };
}

chrome.runtime.onMessage.addListener((message, _sender, respond) => {
  void answer(message as ExtensionRequest).then(respond);
  return true;
});

setInterval(() => send({ type: "ping" }), HEARTBEAT_MS);
void chrome.alarms.create("reconnect", { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(() => {
  void connect();
  void keepPaired();
});
chrome.runtime.onStartup.addListener(() => void connect());
chrome.runtime.onInstalled.addListener(() => void connect());
void connect();

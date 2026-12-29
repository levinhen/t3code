# Built-in browser

T3 Code includes a built-in preview browser beside your conversation so you and your agents can inspect local dev servers, annotate UI issues, record flows, and test web apps without leaving the thread.

## Open and navigate

- Open the right panel in a thread and choose **Browser** (or click a running dev server in the thread's **Servers** list).
- **Local vs. remote**: On the desktop app, tabs for your local environment run natively. On web, mobile, or remote environments, tabs stream from the host's headless Chromium (~120 MB one-time download; see [Browser host setup](./remote-access.md#browser-host-setup)). On desktop, tabs you open for a remote environment can also load locally over the [preview tunnel](./remote-access.md#browser-on-a-remote-environment).
- **Passkeys**: Streamed tabs can't use passkeys from the device you're viewing on. If nothing answers a passkey sign-in or registration you start, it fails after about 30 seconds. Use another sign-in method or your own browser.
- **Find on page**: Press `mod+f` inside a desktop browser tab (or use its **⋮** menu if the page intercepts `mod+f`).
- **Default browser (macOS)**: You can set the desktop app as your [default web browser](./default-browser.md).
- **From the terminal**: On Linux hosts, pages that commands in a thread's terminal open, like sign-in links, can open as tabs here. On the desktop app this follows **Open links in** ([details](./terminal.md#links-that-open-a-browser)).

## Profiles, viewports, and settings

Configure defaults in **Settings → Browser**:

- **Browser profiles**: Maintain separate cookie/storage profiles and set a **Default browser profile**. Desktop users can copy signed-in cookies from Chrome, Safari, Firefox, Zen, or Helium ([Import browser sessions](./browser-import.md)).
- **Viewport, zoom & appearance**: Set **Default browser viewport** (fill, freeform, or phone/tablet presets with portrait/landscape rotation), **Default browser zoom**, and **Default browser appearance** (system/light/dark).
- **Links & search**: Configure **Open links in** and **Search engine**.

## Pick elements, annotate, and record

- **Element picker & annotations**: Pick elements or annotate regions on the page to attach them directly into the composer as inline context chips.
- **Screen recordings**: Record browser interactions directly from the tab toolbar. Configure **Browser recording frame rate**, **Show key presses in recordings**, and **Show mouse presses in recordings** in **Settings → Browser**.

## Agent browser access

Agents can open tabs, navigate, click, type, inspect accessibility snapshots, and take screenshots using T3 Code's `preview_*` tools.

- Toggle **Settings → Browser → Agent browser access** (per environment or project override; takes effect when the next agent session starts). When it is off, T3 Code also stops turning on [Claude in Chrome](./providers-claude.md#claude-in-chrome) automatically. Your own Claude in Chrome settings, such as `--chrome`, still apply.
- **Floating preview**: By default, agent-opened tabs float over chat, and closing the right panel floats its browser tab (**Settings → Browser → Auto-show floating preview**). Turn this off to open agent tabs in the right panel instead and to close the panel without a float.
- **Take control**: Click **Take control** before interacting with an agent's tab, and release control when you want the agent to resume.

## Use your own Chrome

Tabs on the **Chrome** browser profile open in your everyday Chrome, with its logins, instead of T3 Code's built-in browser. Every agent drives them with the same browser tools.

1. In Chrome, open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and choose `~/.t3/chrome-extension`.
2. In **Settings → Browser → Chrome extension**, click **Copy connection link**, then paste the link into the extension's popup.
3. Pick the **Chrome** profile for a tab, or make it your **Default browser profile**.

- Agent tabs open in their own Chrome windows: one per task group, or per project and model outside a group. Each window's tab group shows a short number and the group's name. The windows open in the background and never take focus; a purple cursor shows where the agent clicks.
- While an agent works in a tab, Chrome shows a "started debugging this browser" bar. It goes away when the agent's turn ends or after two idle minutes. Clicking **Cancel** on the bar hands the tab back to you; the agent reaches Chrome again only by opening a new tab.
- The tab also shows in T3 Code's browser panel, streamed from Chrome. Closing it in either place closes it in both.
- Tabs an agent opened close by themselves a few seconds after its turn ends, and a window closes with its last tab. When an agent wants you to look at a page, it hands the tab over instead: the page moves into your own Chrome window as a background tab and stays until you close it. Tabs you opened yourself, and tabs you took over with **Cancel**, are never closed for you.
- To disconnect, use the extension's popup, or revoke **Chrome extension** in **Settings → Sharing & access**.

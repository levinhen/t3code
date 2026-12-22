# Visual replies and MCP apps

Agents can render self-contained HTML visuals (charts, diagrams, tables, image collages, mockups) and interactive MCP Apps inline in a thread on web, desktop, and mobile.

## Visual replies (HTML renders)

Ask an agent for a visual (e.g. "show this as a chart" or "make a collage of these screenshots"). The rendered page appears above the agent's reply, adapts to your light/dark theme, and runs sandboxed away from your T3 Code session.

- **Local images**: Embedded when published so they stay intact even if the original files move or are deleted. Only threads with Full access can reference a local image by path; other threads embed it as a `data:` URI.
- **Preview browser**: Before publishing, agents verify their visual with T3 Code's bundled headless Chromium (~120 MB one-time download, shared with [remote browser tabs](./remote-access.md#browser-host-setup)).
- **Network restrictions**: Previews can load public CDN assets but block private/local-network IPs. If Clash/Mihomo fake-IP DNS causes CDN loads to fail, inline the resource, add the host to `fake-ip-filter`, or switch proxy DNS to `redir-host`.

## Design a page step by step

Send `/design` with what you want, such as `/design a pricing page for our invoicing tool`, from any thread or a new one. T3 Code starts a thread for the design and opens its design page: the conversation on the left, and beside it the pages themselves, with buttons for what comes next. It is available on web and desktop.

1. **Brief**: The agent looks at your project and asks up to three questions. Answer the ones you care about.
2. **Directions**: Three pages side by side. Select one to go on with it, or two to mix them. You can also ask for three more like one, or start over with three new ones. Earlier rounds stay available.
3. **Refine**: Ask for a phone layout, a bolder or calmer version, or a change in your own words. To change only some parts, turn on **Select on the page** and click them. Selecting a part also opens the design's controls for color, spacing, and layout beside the page. They apply to the whole design. Close them if you only want to write; the part stays selected.
4. **Hand off**: T3 Code writes a message with the design file, the values you settled on, and how you got there, and puts it in the composer of a new thread or of the thread you came from. Read it over and send it to have the design built in your project.

What you type in the conversation works on what you selected, which shows above the message box: with page B selected, it changes B; with A and B selected, it mixes them. With no page selected in **Directions**, it is an ordinary message. Words you have typed but not sent go along when you press a button on the page.

Buttons that ask for new pages or changes run an agent turn. Picking a page, moving sliders, and going back to an earlier step do not.

The design's thread is a normal thread in the sidebar. Open it any time to continue where you left off. The thread list is hidden while you are on a design page and comes back when you leave; what is waiting for you still shows at the bottom left. The arrows next to the title open the full conversation, and **Design page** brings you back. In a narrow window, a button at the top right switches between the page and the conversation. The files are in a `design/` folder in the project; a design started from a new worktree's draft goes in the project's main folder.

### Controls and versions

The same controls appear below the page when you open a design file in the file panel.

- **Changes are immediate**: The page updates as you drag, and T3 Code saves the new value to the file. No agent turn runs, and the agent sees your values the next time it reads the file.
- **Reset**: Puts back the values from before your changes. Edits the agent made meanwhile stay.
- **Versions**: The history button above the page lists earlier states of the design, from your changes and the agent's. Pick one to put it back in the file; the state it replaces stays in the list, so you can return to it. T3 Code saves a version when the file is open, and keeps the last 30.
- **Add your own control**: Any HTML file in the project can have them. Put a comment after a CSS variable in the page's `<style>` block, on the same line. The variable must be used in the page's CSS.

```css
:root {
  --accent: #28665c; /* tweak: Accent */
  --radius: 12px; /* tweak: Corner radius [0..24] */
  --density: 1; /* tweak: Density [0.8..1.4 step 0.05] */
  --card-layout: row; /* tweak: Card layout [row | column] */
}
```

Controls and versions are available on web and desktop, for files in the project that you can edit, up to 1 MB.

### Compare files in the file panel

HTML files named like `pricing.a.html` and `pricing.b.html` open side by side in the file panel.

- **Open**: Shows one variant alone, with its controls and versions. The compare button above the page goes back.
- **Use this one**: Copies the variant to `pricing.html`. The variants stay, and a `pricing.html` that was already there becomes one of its versions.

## MCP apps

MCP servers supporting the [MCP Apps](https://github.com/modelcontextprotocol/ext-apps) standard render interactive UIs directly below their tool calls (supported on Codex and Claude Code 2.1.301+ on up-to-date T3 servers).

- **Safety**: T3 Code asks before an MCP app runs non-read-only server tools, posts messages to the thread, opens links (mobile), or saves files. Navigating away from its own page stops the app.
- **Session requirement**: Apps remain viewable after a turn ends, but interacting with them requires the thread's agent session to be running.
- **Full screen**: Expand an app full screen and press `Esc` (or the corner button) to return to the thread.

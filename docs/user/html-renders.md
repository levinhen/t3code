# Visual replies and MCP apps

Agents can render self-contained HTML visuals (charts, diagrams, tables, image collages, mockups) and interactive MCP Apps inline in a thread on web, desktop, and mobile.

## Visual replies (HTML renders)

Ask an agent for a visual (e.g. "show this as a chart" or "make a collage of these screenshots"). The rendered page appears above the agent's reply, adapts to your light/dark theme, and runs sandboxed away from your T3 Code session.

- **Find in thread** searches the text saved when a visual is published. It jumps to the matching visual and outlines it. You cannot search visuals published before this version or on a server without the headless browser.
- **Local images**: Embedded when published so they stay intact even if the original files move or are deleted. Only threads with Full access can reference a local image by path; other threads embed it as a `data:` URI.
- **Preview browser**: Before publishing, agents verify their visual with T3 Code's bundled headless Chromium (~120 MB one-time download, shared with [remote browser tabs](./remote-access.md#browser-host-setup)).
- **Network restrictions**: Previews can load public CDN assets but block private/local-network IPs. If Clash/Mihomo fake-IP DNS causes CDN loads to fail, inline the resource, add the host to `fake-ip-filter`, or switch proxy DNS to `redir-host`.

## Design a page on a canvas

Send `/design` with what you want, such as `/design a pricing page for our invoicing tool`, in any thread or a new one. On web and desktop, the canvas opens beside your conversation in the same thread. It shows your brief, every page the agent makes, and lines that show which page came from which.

1. **Brief**: The agent looks at your project and asks up to three questions. Answer the ones you care about, then ask for three directions.
2. **Rounds**: Each round is a row of three pages. Select one and choose **Go on with this**, or ask for three more like it. Select two, from any rounds, to mix them. **Three new ones** starts over without losing the earlier rows.
3. **Page**: The page you went on with gets its own place. Select it to ask for a phone layout, a bolder or calmer version, three more from it, or a change in your own words. To change only some parts, choose **Select on the page** and click them. Selecting a part also opens the design's controls for color, spacing, and layout. They apply to the whole design. Close them if you only want to write; the part stays selected.
4. **Have an agent build it**: T3 Code returns to the conversation and drafts a message with the design file, the values you settled on, and how you got there. You can also choose a new thread. Review the message and send it when you’re ready to build.

Drag or scroll to move around the canvas, and pinch or hold Cmd/Ctrl while scrolling to zoom. Double-click a page, or choose **Enlarge**, to use it: its buttons and scrolling work until you choose **Exit**.

What you type in the conversation is about what you selected, which shows above the message box: with a page selected, it changes that page; with two selected, it mixes them. With nothing selected, it is an ordinary message; new pages the agent makes from it become the next round. Words you have typed but not sent go along when you press a button on the canvas.

Put drafts you gave up on away, so that other agents that read the design do not take them in. Click a round's name to select the whole round, or choose **Box select** and drag a box around pages, then **Move to old drafts**. They leave the canvas for one line at the bottom and their files move to an `old/` folder beside the design. Click the line to look at them; select one and choose **Put back** to return it. The page you are refining stays, and the agent that builds the design is told to skip `old/`.

With Claude, a page appears on the canvas while it is being written, and a change shows as the agent types it. Other agents' pages appear when each file is saved.

Buttons that ask for new pages or changes run an agent turn. Going on with a page, moving sliders, and going back to an earlier version do not.

After saving a round or editing a page, the agent decides whether seeing the result would help. It can check a desktop or phone preview and fix problems in the same turn. Ask for a specific width or say to skip the check.

When you explain what looks wrong, the agent can save a short, exact excerpt of your criticism for future designs on the same server. The file is created with the first example. After drafting, the agent sees up to 24 recent examples. Choosing a page or moving one to old drafts teaches it no style. To remove an example, delete its line in `design/DESIGN.md` under the server's data directory (normally `~/.t3/userdata`). Delete the file to start over.

The thread list hides when you first open a canvas. If you open it again, T3 Code remembers that choice for canvases in this thread on this device. Leaving the canvas restores the usual sidebar. The arrows next to the title open the full conversation, and **Design page** brings you back. In a narrow window, use the button at the top right to switch between the canvas and the conversation.

Send `/design` again to start another design in the same thread. Use the menu next to the canvas title to return to an earlier design. Each design has its own folder under `design/` in the thread's workspace.

### Design several screens together

Ask an agent in any thread to design the screens and organize them, as in `Design four screens for our shop: sign in, orders, one order, and settings. You organize it.` The thread becomes a canvas with a frame for each screen, and a separate agent makes each one.

1. **Choose the look**: One screen comes first, with three directions. Go on with the one you like, and change it until it is right.
2. **Start the other screens**: They follow that look and are made at the same time, one page each. When all are done, the agent you asked compares them and evens out what does not match.
3. **Change one**: Select a screen and write, or use its buttons. That goes to the agent that made it and leaves the others alone. With nothing selected, you talk to the agent that organizes them, for example to add a screen. You can also write in the thread that makes a screen: it shows its conversation, and **Design page** at the top leads back to the canvas.
4. **Have an agent build it**: The message covers every screen that has a page.

**All screens** brings the set back into view; **See all** also shows the rounds the pages came from. Name a model to have the screens made by it; otherwise they use the same one as the thread.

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

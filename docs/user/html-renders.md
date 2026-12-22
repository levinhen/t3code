# Visual replies and MCP apps

Agents can render self-contained HTML visuals (charts, diagrams, tables, image collages, mockups) and interactive MCP Apps inline in a thread on web, desktop, and mobile.

## Visual replies (HTML renders)

Ask an agent for a visual (e.g. "show this as a chart" or "make a collage of these screenshots"). The rendered page appears above the agent's reply, adapts to your light/dark theme, and runs sandboxed away from your T3 Code session.

- **Local images**: Embedded when published so they stay intact even if the original files move or are deleted. Only threads with Full access can reference a local image by path; other threads embed it as a `data:` URI.
- **Preview browser**: Before publishing, agents verify their visual with T3 Code's bundled headless Chromium (~120 MB one-time download, shared with [remote browser tabs](./remote-access.md#browser-host-setup)).
- **Network restrictions**: Previews can load public CDN assets but block private/local-network IPs. If Clash/Mihomo fake-IP DNS causes CDN loads to fail, inline the resource, add the host to `fake-ip-filter`, or switch proxy DNS to `redir-host`.

## Adjust a design yourself

Ask an agent to design a page you want to refine (e.g. "design a pricing page I can adjust"). It writes an HTML file in your project and links it. Open the file, and controls for the values that matter most, such as the accent color, corner radius, or layout, appear below the page.

- **Changes are immediate**: The page updates as you drag, and T3 Code saves the new value to the file. No agent turn runs, and the agent sees your values the next time it reads the file.
- **Reset**: Puts back the values from before your changes. Edits the agent made meanwhile stay.
- **Versions**: The history button above the page lists earlier states of the design, from your changes and the agent's. Pick one to put it back in the file; the state it replaces stays in the list, so you can return to it. T3 Code saves a version when the file is open in the panel, and keeps the last 30.
- **Add your own control**: Put a comment after a CSS variable in the page's `<style>` block, on the same line. The variable must be used in the page's CSS.

```css
:root {
  --accent: #28665c; /* tweak: Accent */
  --radius: 12px; /* tweak: Corner radius [0..24] */
  --density: 1; /* tweak: Density [0.8..1.4 step 0.05] */
  --card-layout: row; /* tweak: Card layout [row | column] */
}
```

Controls and versions are available on web and desktop, for files in the project that you can edit, up to 1 MB. For any other change, ask the agent.

### Compare variants

Ask for several directions (e.g. "design a pricing page, give me three options"). The agent writes one file per option, such as `pricing.a.html` and `pricing.b.html`, and opening any of them shows all of them side by side.

- **Open**: Shows one variant alone, with its controls and versions. The compare button above the page goes back.
- **Use this one**: Copies the variant to `pricing.html`, where you and the agent go on. The variants stay, and a `pricing.html` that was already there becomes one of its versions.

## MCP apps

MCP servers supporting the [MCP Apps](https://github.com/modelcontextprotocol/ext-apps) standard render interactive UIs directly below their tool calls (supported on Codex and Claude Code 2.1.301+ on up-to-date T3 servers).

- **Safety**: T3 Code asks before an MCP app runs non-read-only server tools, posts messages to the thread, opens links (mobile), or saves files. Navigating away from its own page stops the app.
- **Session requirement**: Apps remain viewable after a turn ends, but interacting with them requires the thread's agent session to be running.
- **Full screen**: Expand an app full screen and press `Esc` (or the corner button) to return to the thread.

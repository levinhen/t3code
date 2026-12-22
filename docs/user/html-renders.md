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
- **Add your own control**: Put a comment after a CSS variable in the page's `<style>` block, on the same line. The variable must be used in the page's CSS.

```css
:root {
  --accent: #28665c; /* tweak: Accent */
  --radius: 12px; /* tweak: Corner radius [0..24] */
  --density: 1; /* tweak: Density [0.8..1.4 step 0.05] */
  --card-layout: row; /* tweak: Card layout [row | column] */
}
```

Controls are available on web and desktop, for files in the project that you can edit. For any other change, ask the agent.

## MCP apps

MCP servers supporting the [MCP Apps](https://github.com/modelcontextprotocol/ext-apps) standard render interactive UIs directly below their tool calls (supported on Codex and Claude Code 2.1.301+ on up-to-date T3 servers).

- **Safety**: T3 Code asks before an MCP app runs non-read-only server tools, posts messages to the thread, opens links (mobile), or saves files. Navigating away from its own page stops the app.
- **Session requirement**: Apps remain viewable after a turn ends, but interacting with them requires the thread's agent session to be running.
- **Full screen**: Expand an app full screen and press `Esc` (or the corner button) to return to the thread.

// Runs in an isolated world on the page; page scripts never see its globals.
export function drawAgentCursor(x: number, y: number, click: boolean) {
  type Cursor = {
    host: HTMLElement;
    arrow: SVGElement;
    ring: HTMLElement;
    hide: ReturnType<typeof setTimeout> | undefined;
  };
  const scope = globalThis as unknown as { __t3AgentCursor?: Cursor };
  let cursor = scope.__t3AgentCursor;
  if (!cursor || !cursor.host.isConnected) {
    const host = document.createElement("t3-agent-cursor");
    host.setAttribute("aria-hidden", "true");
    host.style.cssText =
      "position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none;";
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `<style>
      .c{position:fixed;left:0;top:0;transition:transform 150ms ease-out,opacity 300ms;will-change:transform}
      .r{position:fixed;left:-14px;top:-14px;width:28px;height:28px;border-radius:50%;
        border:2px solid #7c3aed;opacity:0;transform:scale(.4);transition:transform 250ms ease-out,opacity 250ms}
    </style>
    <div class="r"></div>
    <svg class="c" width="22" height="24" viewBox="0 0 22 24"><path d="M2 2 L2 20 L7 15.5 L10.5 22.5 L13.5 21 L10 14 L17 14 Z"
      fill="#7c3aed" stroke="white" stroke-width="1.6" stroke-linejoin="round"/></svg>`;
    document.documentElement.append(host);
    cursor = {
      host,
      arrow: root.querySelector("svg") as SVGElement,
      ring: root.querySelector(".r") as HTMLElement,
      hide: undefined,
    };
    scope.__t3AgentCursor = cursor;
  }
  cursor.arrow.style.opacity = "1";
  cursor.arrow.style.transform = `translate(${x - 2}px, ${y - 2}px)`;
  if (click) {
    const ring = cursor.ring;
    ring.style.transition = "none";
    ring.style.opacity = "0.9";
    ring.style.transform = `translate(${x}px, ${y}px) scale(.4)`;
    void ring.offsetWidth;
    ring.style.transition = "";
    ring.style.opacity = "0";
    ring.style.transform = `translate(${x}px, ${y}px) scale(1.4)`;
  }
  clearTimeout(cursor.hide);
  const arrow = cursor.arrow;
  cursor.hide = setTimeout(() => (arrow.style.opacity = "0"), 2500);
}

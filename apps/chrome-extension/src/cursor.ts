// These run in an isolated world on the page; page scripts never see their globals.

/** Returns the milliseconds left until the cursor reaches the point. */
export function drawAgentCursor(x: number, y: number, click: boolean): number {
  type Cursor = {
    host: HTMLElement;
    pointer: HTMLElement;
    arrow: SVGElement;
    glow: HTMLElement;
    ring: HTMLElement;
    target: { x: number; y: number };
    arrives: number;
    trails: number;
    topLayer: Element[];
    hide: ReturnType<typeof setTimeout> | undefined;
  };
  const scope = globalThis as unknown as { __t3AgentCursor?: Cursor };
  let cursor = scope.__t3AgentCursor;
  if (!cursor?.host.isConnected) {
    // An earlier attachment's world may have left one this world cannot reach.
    document.querySelectorAll("t3-agent-cursor").forEach((stale) => stale.remove());
    const host = document.createElement("t3-agent-cursor");
    host.setAttribute("aria-hidden", "true");
    // The top layer keeps it above modal dialogs, which no z-index can beat.
    host.popover = "manual";
    host.style.cssText =
      "position:fixed;inset:0 auto auto 0;width:0;height:0;margin:0;padding:0;border:0;" +
      "background:none;overflow:visible;z-index:2147483647;pointer-events:none;";
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `<style>
      .p{position:fixed;left:0;top:0}
      .g{position:absolute;left:-40px;top:-40px;width:80px;height:80px;border-radius:50%;
        background:radial-gradient(circle,rgba(221,214,254,.8) 0,rgba(167,139,250,.55) 14%,
          rgba(124,58,237,.24) 38%,rgba(124,58,237,.08) 56%,rgba(124,58,237,0) 70%)}
      .a{position:absolute;left:-3px;top:-3px;transform-origin:3px 3px;
        filter:drop-shadow(0 1px 2px rgba(0,0,0,.5))}
      .r{position:fixed;left:-20px;top:-20px;width:40px;height:40px;box-sizing:border-box;
        border-radius:50%;border:3px solid #7c3aed;box-shadow:0 0 0 1.5px rgba(255,255,255,.85);opacity:0}
      .t{position:fixed;left:0;top:0;width:1px;height:1px;overflow:visible}
    </style>
    <div class="r"></div>
    <div class="p"><div class="g"></div><svg class="a" width="33" height="36" viewBox="0 0 22 24">
      <path d="M2 2 L2 20 L7 15.5 L10.5 22.5 L13.5 21 L10 14 L17 14 Z"
        fill="#7c3aed" stroke="white" stroke-width="1.6" stroke-linejoin="round"/></svg></div>`;
    document.documentElement.append(host);
    host.showPopover();
    const pointer = root.querySelector(".p") as HTMLElement;
    pointer.style.transform = `translate(${x}px, ${y}px)`;
    cursor = {
      host,
      pointer,
      arrow: root.querySelector(".a") as SVGElement,
      glow: root.querySelector(".g") as HTMLElement,
      ring: root.querySelector(".r") as HTMLElement,
      target: { x, y },
      arrives: 0,
      trails: 0,
      topLayer: [],
      hide: undefined,
    };
    scope.__t3AgentCursor = cursor;
  }
  const { host, pointer, arrow, glow, ring, topLayer: shown } = cursor;
  // A dialog or popover the page opened since covers the cursor until it rejoins the top layer.
  const topLayer = [...document.querySelectorAll(":modal, :popover-open")].filter(
    (element) => element !== host,
  );
  if (topLayer.some((element) => !shown.includes(element))) {
    host.hidePopover();
    host.showPopover();
  }
  cursor.topLayer = topLayer;

  const now = performance.now();
  if (Math.hypot(x - cursor.target.x, y - cursor.target.y) > 1) {
    // Starts from where it is drawn now, even mid-flight.
    const from = new DOMMatrixReadOnly(getComputedStyle(pointer).transform);
    const [x0, y0] = [from.m41, from.m42];
    const distance = Math.hypot(x - x0, y - y0);
    const duration = Math.min(500, 120 + 80 * Math.log2(1 + distance / 30));
    // A hand moves in a slight arc, not a ruler line.
    const bend = Math.min(distance * 0.15, 80) / Math.max(distance, 1);
    const cx = (x0 + x) / 2 + (y - y0) * bend;
    const cy = (y0 + y) / 2 - (x - x0) * bend;
    const id = `t${++cursor.trails}`;
    pointer.insertAdjacentHTML(
      "beforebegin",
      `<svg class="t"><defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse"
        x1="${x0}" y1="${y0}" x2="${x}" y2="${y}"><stop offset="0" stop-color="#a78bfa" stop-opacity="0"/>
        <stop offset="1" stop-color="#7c3aed" stop-opacity=".8"/></linearGradient></defs>
        <path d="M${x0} ${y0} Q${cx} ${cy} ${x} ${y}" fill="none" stroke="url(#${id})"
          stroke-width="3" stroke-linecap="round"/></svg>`,
    );
    const trail = pointer.previousElementSibling as SVGSVGElement;
    const path = trail.querySelector("path") as SVGPathElement;
    const length = path.getTotalLength();
    const moves: Keyframe[] = [];
    const draws: Keyframe[] = [];
    for (let step = 0; step <= 24; step++) {
      const t = step / 24;
      // Minimum-jerk timing: speeds up, then settles onto the target like a real hand.
      const along = t * t * t * (10 - 15 * t + 6 * t * t);
      const point = path.getPointAtLength(along * length);
      moves.push({ transform: `translate(${point.x}px, ${point.y}px)` });
      draws.push({ strokeDashoffset: `${length * (1 - along)}px` });
    }
    path.style.strokeDasharray = `${length}px`;
    pointer.getAnimations().forEach((animation) => animation.cancel());
    pointer.style.transform = `translate(${x}px, ${y}px)`;
    pointer.animate(moves, { duration });
    path.animate(draws, { duration, fill: "forwards" });
    const fade = trail.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: 700,
      delay: duration,
      easing: "ease-in",
      fill: "forwards",
    });
    const drop = () => trail.remove();
    fade.finished.then(drop, drop);
    glow.animate(
      [
        { transform: "scale(1.5)", opacity: 0.5 },
        { transform: "scale(1)", opacity: 1 },
      ],
      { duration: 380, delay: duration, easing: "ease-out" },
    );
    cursor.target = { x, y };
    cursor.arrives = now + duration;
  }
  const wait = Math.max(0, cursor.arrives - now);
  if (click) {
    const at = `translate(${x}px, ${y}px)`;
    ring.animate(
      [
        { transform: `${at} scale(.3)`, opacity: 1 },
        { transform: `${at} scale(1.6)`, opacity: 0 },
      ],
      { duration: 450, delay: wait, easing: "ease-out" },
    );
    arrow.animate(
      [{ transform: "scale(1)" }, { transform: "scale(.8)", offset: 0.35 }, { transform: "scale(1)" }],
      { duration: 220, delay: wait },
    );
  }
  clearTimeout(cursor.hide);
  // The extension removes it when it lets go of the tab; this covers a lost debugger.
  cursor.hide = setTimeout(() => host.remove(), 180_000);
  return Math.round(wait);
}

export function hideAgentCursor(hidden: boolean) {
  document.querySelectorAll("t3-agent-cursor").forEach((host) => {
    (host as HTMLElement).style.visibility = hidden ? "hidden" : "";
  });
}

export function removeAgentCursor() {
  document.querySelectorAll("t3-agent-cursor").forEach((host) => host.remove());
}

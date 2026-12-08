export type ComposerFxKind = "input" | "type" | "erase" | "press" | "send" | "complete";

export interface ComposerFxPoint {
  readonly x: number;
  readonly y: number;
}

/** CSS px the canvas reaches past the card for the outer glow; matches its `-inset-[20px]` class. */
const GLOW_ROOM = 20;
const MAX_EFFECTS = 8;
const DURATION_MS: Record<ComposerFxKind, number> = {
  input: 650,
  type: 520,
  erase: 420,
  press: 600,
  send: 900,
  complete: 1500,
};
const KIND_CODE: Record<ComposerFxKind, number> = {
  input: 0,
  send: 1,
  complete: 2,
  type: 3,
  erase: 4,
  press: 5,
};
/** CSS px a keystroke effect reaches along the top edge; frames with only those draw that box. */
const KEYSTROKE_REACH = 48;
/** CSS px below the top edge a keystroke effect reaches. */
const KEYSTROKE_DEPTH = 16;
/**
 * Within a burst of typing, a keystroke plays only once the caret is this many CSS px from the last
 * one that did: pinyin and other IME input move the caret a few px per key.
 */
const KEYSTROKE_SPACING = 56;
/** A pause this long ends a burst, so the next keystroke plays wherever the caret is. */
const KEYSTROKE_BURST_GAP_MS = 600;
const FALLBACK_ACCENT: Rgb = [0.35, 0.45, 0.95];
const FALLBACK_SUCCESS: Rgb = [0.06, 0.72, 0.5];
const FALLBACK_MUTED: Rgb = [0.55, 0.55, 0.58];

type Rgb = readonly [number, number, number];

type OriginSource = ComposerFxPoint | (() => ComposerFxPoint | undefined) | undefined;

interface ActiveEffect {
  readonly kind: ComposerFxKind;
  readonly start: number;
  readonly origin: OriginSource;
  /**
   * Set on the first frame, so keystrokes never force a layout read. Measured from the host's left
   * and bottom edges: the card is bottom-anchored and shrinks after a send.
   */
  offset: { readonly fromLeft: number; readonly fromBottom: number } | null;
}

interface Engine {
  readonly canvas: HTMLCanvasElement;
  readonly gl: WebGLRenderingContext;
  readonly uniforms: Record<
    "size" | "card" | "radius" | "scale" | "accent" | "success" | "muted" | "fx",
    WebGLUniformLocation | null
  >;
  readonly fxData: Float32Array;
  host: HTMLElement | null;
  effects: ActiveEffect[];
  frame: number | null;
  themeStale: boolean;
  accent: Rgb;
  success: Rgb;
  muted: Rgb;
  radius: number;
  lastKeystroke: KeystrokeMark | null;
}

const VERTEX_SOURCE = `
attribute vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }
`;

const FRAGMENT_SOURCE = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 uSize;
uniform vec4 uCard;
uniform float uRadius;
uniform float uScale;
uniform vec3 uAccent;
uniform vec3 uSuccess;
uniform vec3 uMuted;
uniform vec4 uFx[${MAX_EFFECTS}];

float roundBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

float easeOut(float t) {
  float u = 1.0 - t;
  return 1.0 - u * u * u;
}

float hash(vec2 v) {
  return fract(sin(dot(v, vec2(12.9898, 78.233))) * 43758.5453);
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, uSize.y - gl_FragCoord.y);
  vec2 halfSize = uCard.zw * 0.5;
  vec2 center = uCard.xy + halfSize;
  vec2 q = p - center;
  float s = uScale;
  float d = roundBox(q, halfSize, uRadius);
  float rim = exp(-abs(d) / (1.2 * s));
  float halo = exp(-max(d, 0.0) / (6.0 * s)) * smoothstep(-3.0 * s, s, d)
    * (1.0 - smoothstep(0.45, 1.0, d / (${GLOW_ROOM}.0 * s)));
  float inside = clamp(0.5 - d / s, 0.0, 1.0);
  float innerEdge = d < 0.0 ? exp(d / (14.0 * s)) : 0.0;

  vec3 color = vec3(0.0);
  float alpha = 0.0;
  for (int i = 0; i < ${MAX_EFFECTS}; i++) {
    vec4 fx = uFx[i];
    float t = fx.w;
    if (t < 0.0) continue;
    float u = 1.0 - t;
    float dist = length(p - fx.xy);
    float a;
    vec3 c = uAccent;
    int kind = int(fx.z + 0.5);
    if (kind == 0) {
      // Typing starts: a ripple from the caret that wakes the nearby border.
      float x = (dist - easeOut(t) * 110.0 * s) / (14.0 * s);
      float ring = exp(-x * x);
      float near = exp(-dist / (90.0 * s));
      a = u * u * smoothstep(0.0, 0.08, t)
          * (ring * (0.9 * rim + 0.5 * halo + 0.16 * inside) + near * (0.55 * rim + 0.3 * halo))
        + u * u * u * exp(-dist / (9.0 * s)) * 0.45 * inside;
    } else if (kind == 3) {
      // A keystroke: the top edge above the caret swells out into a bell curve and settles back.
      // Below the edge the bell falls off fast, so near a corner it fades instead of running down the side.
      vec2 off = vec2(p.x - fx.x, 3.0 * max(p.y - fx.y, 0.0)) / (mix(11.0, 14.0, t) * s);
      float bell = exp(-0.5 * dot(off, off));
      float swell = smoothstep(0.0, 0.3, t) * (1.0 - smoothstep(0.3, 1.0, t));
      float e = (d - 8.0 * s * swell * bell) / s;
      a = swell * bell * (0.8 * exp(-e * e / 1.4) + 0.25 * exp(-abs(e) / 4.0));
    } else if (kind == 4) {
      // A deletion: two sparks close in on the top edge and a few specks drift up off it.
      float x = (dist - (1.0 - easeOut(t)) * 22.0 * s) / (4.0 * s);
      float seed = hash(fx.xy);
      float dust = 0.0;
      for (int k = 0; k < 4; k++) {
        float fk = float(k);
        float side = fract(seed + fk * 0.618034) - 0.5;
        float rise = 5.0 + 9.0 * fract(seed * 7.0 + fk * 0.37);
        vec2 speck = fx.xy + vec2(side * 24.0, -rise) * s * easeOut(t);
        float e = length(p - speck) / s;
        dust += exp(-e * e / 2.2);
      }
      a = 0.45 * u * exp(-x * x) * (rim + 0.5 * halo) + 0.7 * u * dust;
      c = uMuted;
    } else if (kind == 5) {
      // A click on the card: a ripple from the pointer that catches the border.
      float r = easeOut(t) * 160.0 * s;
      float x = (dist - r) / (mix(8.0, 26.0, t) * s);
      float ring = exp(-x * x);
      float fill = (1.0 - smoothstep(r - 30.0 * s, r + 4.0 * s, dist)) * exp(-dist / (90.0 * s));
      a = pow(u, 1.5) * (ring * (0.6 * rim + 0.35 * halo + 0.1 * inside) + 0.06 * fill * inside)
        + pow(u, 4.0) * exp(-dist / (8.0 * s)) * 0.3 * inside;
    } else if (kind == 1) {
      // Send: a wave from the send button that lights the border as it passes.
      float reach = length(abs(fx.xy - center) + halfSize);
      float r = easeOut(t) * reach * 1.04;
      float x = (dist - r) / (mix(16.0, 44.0, t) * s);
      float ring = exp(-x * x);
      float trail = dist < r ? exp(-(r - dist) / (150.0 * s)) : 0.0;
      a = pow(u, 1.4) * (rim * (ring + 0.5 * trail) + halo * (0.6 * ring + 0.25 * trail)
          + ring * (0.22 * innerEdge + 0.06 * inside))
        + pow(u, 4.0) * exp(-dist / (18.0 * s)) * 0.3;
    } else if (kind == 2) {
      // Turn finished: light climbs both sides from the bottom and meets at the top.
      vec2 n = q / halfSize;
      float angle = atan(n.y, abs(n.x) + 1e-4);
      float run = clamp(t / 0.72, 0.0, 1.0);
      float head = 1.5707963 - run * run * (3.0 - 2.0 * run) * 3.1415927;
      float behind = angle - head;
      float trail = behind >= 0.0 ? exp(-behind / 0.9) : exp(behind / 0.16);
      float meet = smoothstep(0.55, 0.75, t) * (1.0 - smoothstep(0.75, 1.0, t));
      a = 0.85 * ((1.0 - smoothstep(0.65, 1.0, t)) * trail + 0.3 * meet)
        * (rim + 0.55 * halo + 0.18 * innerEdge);
      c = uSuccess;
    } else {
      a = 0.0;
    }
    color += c * a;
    alpha += a;
  }
  if (alpha <= 0.0) discard;
  // Dither breaks up banding in the soft falloffs; scaling color with alpha keeps the hue.
  float dither = hash(gl_FragCoord.xy) - 0.5;
  float dithered = clamp(alpha + dither / 255.0, 0.0, 1.0);
  color *= dithered / alpha;
  gl_FragColor = vec4(min(color, vec3(dithered)), dithered);
}
`;

// undefined: not tried yet (or the context was lost); null: WebGL is unavailable here.
let engine: Engine | null | undefined;

function compile(gl: WebGLRenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  return gl.getShaderParameter(shader, gl.COMPILE_STATUS) ? shader : null;
}

function createEngine(): Engine | null {
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  canvas.className = "pointer-events-none absolute -inset-[20px] size-[calc(100%+40px)]";
  canvas.hidden = true;
  const gl = canvas.getContext("webgl", {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: "low-power",
  });
  if (!gl) return null;
  const vertex = compile(gl, gl.VERTEX_SHADER, VERTEX_SOURCE);
  const fragment = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SOURCE);
  const program = gl.createProgram();
  if (!vertex || !fragment || !program) return null;
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const position = gl.getAttribLocation(program, "aPos");
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
  gl.clearColor(0, 0, 0, 0);

  const created: Engine = {
    canvas,
    gl,
    uniforms: {
      size: gl.getUniformLocation(program, "uSize"),
      card: gl.getUniformLocation(program, "uCard"),
      radius: gl.getUniformLocation(program, "uRadius"),
      scale: gl.getUniformLocation(program, "uScale"),
      accent: gl.getUniformLocation(program, "uAccent"),
      success: gl.getUniformLocation(program, "uSuccess"),
      muted: gl.getUniformLocation(program, "uMuted"),
      fx: gl.getUniformLocation(program, "uFx"),
    },
    fxData: new Float32Array(MAX_EFFECTS * 4),
    host: null,
    effects: [],
    frame: null,
    themeStale: true,
    accent: FALLBACK_ACCENT,
    success: FALLBACK_SUCCESS,
    muted: FALLBACK_MUTED,
    radius: 16,
    lastKeystroke: null,
  };
  canvas.addEventListener("webglcontextlost", () => {
    if (created.frame !== null) cancelAnimationFrame(created.frame);
    canvas.remove();
    if (engine === created) engine = undefined;
  });
  return created;
}

let colorProbe: CanvasRenderingContext2D | null | undefined;
const colorCache = new Map<string, Rgb>();

/** Theme colors may be oklch() or color-mix(); a 2D canvas resolves any CSS color to sRGB. */
function resolveCssColor(value: string, fallback: Rgb): Rgb {
  const key = value.trim();
  if (key === "") return fallback;
  const cached = colorCache.get(key);
  if (cached) return cached;
  colorProbe ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!colorProbe) return fallback;
  const sentinel = "#010203";
  colorProbe.fillStyle = sentinel;
  colorProbe.fillStyle = key;
  if (colorProbe.fillStyle === sentinel) return fallback;
  colorProbe.clearRect(0, 0, 1, 1);
  colorProbe.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0] = colorProbe.getImageData(0, 0, 1, 1).data;
  const rgb: Rgb = [r / 255, g / 255, b / 255];
  colorCache.set(key, rgb);
  return rgb;
}

function stop(current: Engine) {
  if (current.frame !== null) cancelAnimationFrame(current.frame);
  current.frame = null;
  current.effects = [];
  current.gl.disable(current.gl.SCISSOR_TEST);
  current.gl.clear(current.gl.COLOR_BUFFER_BIT);
  current.canvas.hidden = true;
}

function defaultOrigin(kind: ComposerFxKind, rect: DOMRect): ComposerFxPoint {
  if (kind === "send" || kind === "complete") return { x: rect.right - 24, y: rect.bottom - 20 };
  if (kind === "press") return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  return { x: rect.left + 20, y: rect.top + 24 };
}

/** Sets a new effect's origin. False drops a keystroke that would crowd the last one played. */
function resolveOrigin(current: Engine, effect: ActiveEffect, rect: DOMRect): boolean {
  if (effect.offset) return true;
  const point =
    (typeof effect.origin === "function" ? effect.origin() : effect.origin) ??
    defaultOrigin(effect.kind, rect);
  const fromLeft = point.x - rect.left;
  effect.offset = { fromLeft, fromBottom: rect.bottom - point.y };
  if (effect.kind !== "input" && effect.kind !== "type" && effect.kind !== "erase") return true;
  const { play, mark } = gateKeystroke(current.lastKeystroke, effect.kind, fromLeft, effect.start);
  current.lastKeystroke = mark;
  return play;
}

export interface KeystrokeMark {
  readonly kind: "type" | "erase";
  readonly fromLeft: number;
  readonly seenAt: number;
}

/** Whether a keystroke at `fromLeft` plays, and the mark the next keystroke is checked against. */
export function gateKeystroke(
  last: KeystrokeMark | null,
  kind: "input" | "type" | "erase",
  fromLeft: number,
  at: number,
): { play: boolean; mark: KeystrokeMark } {
  const markKind = kind === "erase" ? "erase" : "type";
  if (
    kind !== "input" &&
    last?.kind === markKind &&
    at - last.seenAt < KEYSTROKE_BURST_GAP_MS &&
    Math.abs(fromLeft - last.fromLeft) < KEYSTROKE_SPACING
  ) {
    return { play: false, mark: { ...last, seenAt: at } };
  }
  return { play: true, mark: { kind: markKind, fromLeft, seenAt: at } };
}

function readTheme(current: Engine, host: HTMLElement) {
  const style = getComputedStyle(host);
  current.accent = resolveCssColor(style.getPropertyValue("--message-action"), FALLBACK_ACCENT);
  current.success = resolveCssColor(style.getPropertyValue("--success"), FALLBACK_SUCCESS);
  current.muted = resolveCssColor(style.getPropertyValue("--muted-foreground"), FALLBACK_MUTED);
  current.radius = Number.parseFloat(style.borderTopLeftRadius) || 16;
  current.themeStale = false;
}

function render(now: number) {
  const current = engine;
  if (!current) return;
  current.frame = null;
  const host = current.host;
  current.effects = current.effects.filter(
    (effect) => now - effect.start < DURATION_MS[effect.kind],
  );
  if (!host?.isConnected || current.effects.length === 0) {
    stop(current);
    return;
  }
  const rect = host.getBoundingClientRect();
  current.effects = current.effects.filter((effect) => resolveOrigin(current, effect, rect));
  if (current.effects.length === 0) {
    stop(current);
    return;
  }
  if (current.themeStale) readTheme(current, host);
  const { canvas, gl, uniforms, fxData } = current;
  const scale = Math.min(window.devicePixelRatio || 1, 2);
  const width = host.clientWidth;
  const height = host.clientHeight;
  const pixelWidth = Math.round((width + GLOW_ROOM * 2) * scale);
  const pixelHeight = Math.round((height + GLOW_ROOM * 2) * scale);
  if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
  if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
  gl.viewport(0, 0, pixelWidth, pixelHeight);
  gl.uniform2f(uniforms.size, pixelWidth, pixelHeight);
  gl.uniform4f(uniforms.card, GLOW_ROOM * scale, GLOW_ROOM * scale, width * scale, height * scale);
  gl.uniform1f(uniforms.radius, current.radius * scale);
  gl.uniform1f(uniforms.scale, scale);
  gl.uniform3fv(uniforms.accent, current.accent);
  gl.uniform3fv(uniforms.success, current.success);
  gl.uniform3fv(uniforms.muted, current.muted);
  fxData.fill(-1);
  // Keystroke effects stay on the top edge above the caret, so a frame with only those shades just
  // that strip; playing them there keeps the text being typed clear.
  let box: { left: number; right: number } | null = { left: Infinity, right: -Infinity };
  // Keeps most of the bell on the straight part of the edge, clear of the rounded corners.
  const edgeInset = current.radius + 20;
  for (const [index, effect] of current.effects.entries()) {
    const { offset } = effect;
    if (!offset) continue;
    const keystroke = effect.kind === "type" || effect.kind === "erase";
    const x =
      GLOW_ROOM +
      (keystroke
        ? Math.max(Math.min(offset.fromLeft, width - edgeInset), edgeInset)
        : offset.fromLeft);
    const y = keystroke ? GLOW_ROOM : GLOW_ROOM + height - offset.fromBottom;
    fxData[index * 4] = x * scale;
    fxData[index * 4 + 1] = y * scale;
    fxData[index * 4 + 2] = KIND_CODE[effect.kind];
    fxData[index * 4 + 3] = Math.min(
      Math.max((now - effect.start) / DURATION_MS[effect.kind], 0),
      1,
    );
    if (box && keystroke) {
      box.left = Math.min(box.left, x - KEYSTROKE_REACH);
      box.right = Math.max(box.right, x + KEYSTROKE_REACH);
    } else {
      box = null;
    }
  }
  gl.uniform4fv(uniforms.fx, fxData);
  // The drawing buffer is cleared after each presented frame, so pixels outside the box stay clear.
  if (box) {
    const left = Math.max(Math.floor(box.left * scale), 0);
    const bottom = Math.max(Math.floor(pixelHeight - (GLOW_ROOM + KEYSTROKE_DEPTH) * scale), 0);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(left, bottom, Math.max(Math.ceil(box.right * scale) - left, 0), pixelHeight - bottom);
  } else {
    gl.disable(gl.SCISSOR_TEST);
  }
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  current.frame = requestAnimationFrame(render);
}

let reducedMotion: MediaQueryList | undefined;

/**
 * Plays a one-shot glow on the composer card around `host`. One WebGL canvas serves every
 * composer and draws only while an effect runs, so an idle composer costs no frames. A function
 * `origin` is read on the effect's first frame instead of now.
 */
export function playComposerFx(
  host: HTMLElement | null,
  kind: ComposerFxKind,
  origin?: OriginSource,
): void {
  if (!host?.isConnected || document.hidden) return;
  reducedMotion ??= window.matchMedia("(prefers-reduced-motion: reduce)");
  if (reducedMotion.matches) return;
  if (engine === undefined) engine = createEngine();
  const current = engine;
  if (!current) return;
  if (current.host !== host) {
    current.effects = [];
    current.lastKeystroke = null;
    host.append(current.canvas);
    current.host = host;
  }
  if (current.frame === null) current.themeStale = true;
  current.effects.push({ kind, start: performance.now(), origin, offset: null });
  if (current.effects.length > MAX_EFFECTS) {
    // Drop the oldest keystroke first so a burst of typing never cuts a send or finish short.
    const keystroke = current.effects.findIndex(
      (effect) => effect.kind === "type" || effect.kind === "erase",
    );
    current.effects.splice(Math.max(keystroke, 0), 1);
  }
  current.canvas.hidden = false;
  current.frame ??= requestAnimationFrame(render);
}

export function readCenterPoint(element: Element | undefined): ComposerFxPoint | undefined {
  if (!element) return undefined;
  const rect = element.getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

/** The caret's position, for an effect that starts where the user is typing. */
export function readCaretPoint(): ComposerFxPoint | undefined {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return undefined;
  const rect = selection.getRangeAt(0).getBoundingClientRect();
  if (rect.height === 0) return undefined;
  return { x: rect.left, y: rect.top + rect.height / 2 };
}

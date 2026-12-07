import type { ExtensionRequest, ExtensionStatus } from "./messages.ts";

const zh = navigator.language.toLowerCase().startsWith("zh");
const text = zh
  ? {
      unpaired: "未连接",
      connecting: "正在连接",
      connected: "已连接",
      error: "连接出错",
      pairHelp: "在 T3 Code 的「设置 → 浏览器」里生成连接链接，粘贴到这里。",
      connect: "连接",
      disconnect: "断开",
      windows: "agent 窗口：",
      noWindows: "还没有 agent 窗口。",
      invalidLink: "这不是有效的 T3 连接链接。",
      permission: "需要允许访问这个 T3 地址才能连接。",
    }
  : {
      unpaired: "Not connected",
      connecting: "Connecting",
      connected: "Connected",
      error: "Connection problem",
      pairHelp: "In T3 Code, open Settings → Browser, create a connection link, and paste it here.",
      connect: "Connect",
      disconnect: "Disconnect",
      windows: "Agent windows:",
      noWindows: "No agent windows yet.",
      invalidLink: "That is not a T3 connection link.",
      permission: "Connecting needs access to this T3 address.",
    };

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const linkInput = element<HTMLTextAreaElement>("link");
const connectButton = element<HTMLButtonElement>("connect");

element("pair-help").textContent = text.pairHelp;
connectButton.textContent = text.connect;
element("disconnect").textContent = text.disconnect;
element("windows-label").textContent = text.windows;

function render(status: ExtensionStatus, note?: string) {
  element("dot").dataset["state"] = status.state;
  element("status").textContent =
    text[status.state] +
    ("origin" in status && status.origin ? ` · ${new URL(status.origin).host}` : "");
  const detail = note ?? (status.state === "error" ? status.message : undefined);
  element("detail").hidden = detail === undefined;
  element("detail").textContent = detail === "invalid-link" ? text.invalidLink : (detail ?? "");
  const paired = status.state === "connected" || status.state === "connecting";
  element("pairing").hidden = paired;
  element("connected").hidden = !paired;
  const windows = status.windows ?? [];
  element("windows").replaceChildren(
    ...(windows.length > 0 ? windows : [text.noWindows]).map((label) => {
      const item = document.createElement("li");
      item.textContent = label;
      return item;
    }),
  );
}

const request = (message: ExtensionRequest) => chrome.runtime.sendMessage<ExtensionStatus>(message);

connectButton.addEventListener("click", async () => {
  const link = linkInput.value.trim();
  let origin: string;
  try {
    const url = new URL(link);
    origin = new URL(url.searchParams.get("host") ?? url.origin).origin;
  } catch {
    render({ state: "unpaired" }, text.invalidLink);
    return;
  }
  // Asked here because only a click may prompt; the worker needs it to reach the server.
  if (!(await chrome.permissions.request({ origins: [`${origin}/*`] }))) {
    render({ state: "unpaired" }, text.permission);
    return;
  }
  connectButton.disabled = true;
  render(await request({ type: "pair", link }));
  connectButton.disabled = false;
});

element("disconnect").addEventListener("click", async () => {
  render(await request({ type: "disconnect" }));
});

void request({ type: "status" }).then((status) => render(status));
setInterval(() => void request({ type: "status" }).then((status) => render(status)), 2000);

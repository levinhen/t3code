import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { registerCommands } from "./dispatcher";
import { startNextNeedsYouTap } from "./nextNeedsYouTap";

function startTap() {
  const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  const jump = vi.fn((event: KeyboardEvent) => event.stopPropagation());
  const stops = [registerCommands({ "thread.nextNeedsYou": jump }), startNextNeedsYouTap()];
  return {
    jump,
    [Symbol.dispose]() {
      for (const stop of stops) stop();
      platform.mockRestore();
    },
  };
}

function mount(tag: string, attributes: Record<string, string> = {}) {
  const element = document.body.appendChild(document.createElement(tag));
  element.tabIndex = 0;
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  element.focus();
  return { element, [Symbol.dispose]: () => element.remove() };
}

it("jumps from a text field and leaves it the release of the keys", async () => {
  using tap = startTap();
  using field = mount("textarea");
  const released: string[] = [];
  field.element.addEventListener("keyup", (event) => released.push(event.key));

  await userEvent.keyboard("{Meta>}{Shift>}{/Shift}{/Meta}");
  expect(tap.jump).toHaveBeenCalledTimes(1);
  expect(released).toEqual(["Shift", "Meta"]);
});

it("does not add a jump to a chord, a click or the two keys in turn", async () => {
  using tap = startTap();
  using _field = mount("textarea");

  await userEvent.keyboard("{Meta>}{Shift>}k{/Shift}{/Meta}");
  await userEvent.keyboard("{Shift>}{/Shift}{Meta>}{/Meta}");
  await userEvent.keyboard("{Meta>}{Shift>}");
  document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  await userEvent.keyboard("{/Shift}{/Meta}");
  expect(tap.jump).not.toHaveBeenCalled();

  // The command's own shortcut contains the tap's keys and still jumps once.
  await userEvent.keyboard("{Meta>}{Shift>}u{/Shift}{/Meta}");
  expect(tap.jump).toHaveBeenCalledTimes(1);
});

it.each([{ "data-keybinding-capture": "" }, { role: "alertdialog" }])(
  "stays quiet inside %o",
  async (attributes) => {
    using tap = startTap();
    using _surface = mount("div", attributes);
    await userEvent.keyboard("{Meta>}{Shift>}{/Shift}{/Meta}");
    expect(tap.jump).not.toHaveBeenCalled();
  },
);

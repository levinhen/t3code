import { describe, expect, it } from "vite-plus/test";

import "~/index.css";
import { act, render } from "../../../test/render";
import { useWorkflowListWidth } from "./forkWorkflowListWidth";

const STORAGE_KEY = "t3code.workflowListWidth";

function Split() {
  const list = useWorkflowListWidth(true);
  return (
    <div className="flex h-40" style={{ width: 1000 }}>
      <section
        aria-label="List"
        ref={list.ref}
        style={list.style}
        className="relative flex w-full flex-col border-r"
      >
        {list.handle}
      </section>
      <section className="min-w-0 flex-1" />
    </div>
  );
}

const pointer = (type: string, x: number) =>
  new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerId: 1,
    pointerType: "mouse",
    button: 0,
    buttons: type === "pointerup" ? 0 : 1,
    clientX: x,
    clientY: 20,
  });

async function drag(separator: HTMLElement, by: number) {
  const box = separator.getBoundingClientRect();
  const x = box.left + box.width / 2;
  await act(() => separator.dispatchEvent(pointer("pointerdown", x)));
  await act(() => separator.dispatchEvent(pointer("pointermove", x + by)));
  await act(() => separator.dispatchEvent(pointer("pointerup", x + by)));
}

describe("useWorkflowListWidth", () => {
  it("drags the list's right edge, keeps room for the detail, and remembers the width", async () => {
    const previous = localStorage.getItem(STORAGE_KEY);
    localStorage.removeItem(STORAGE_KEY);
    try {
      await using screen = await render(<Split />, { router: false });
      const width = () =>
        (screen.getByRole("region", { name: "List" }).element() as HTMLElement).offsetWidth;
      const separator = () =>
        screen.getByRole("separator", { name: "Resize the list" }).element() as HTMLElement;
      expect(width()).toBe(420);

      await drag(separator(), 100);
      expect(width()).toBe(520);
      expect(localStorage.getItem(STORAGE_KEY)).toBe("520");

      // The detail keeps at least 360 of the 1000 pixels.
      await drag(separator(), 400);
      expect(width()).toBe(640);

      await act(() => separator().focus());
      await act(() =>
        separator().dispatchEvent(
          new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
        ),
      );
      expect(width()).toBe(624);

      await screen.unmount();
      await using restored = await render(<Split />, { router: false });
      expect(
        (restored.getByRole("region", { name: "List" }).element() as HTMLElement).offsetWidth,
      ).toBe(624);
    } finally {
      if (previous === null) localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, previous);
    }
  });
});

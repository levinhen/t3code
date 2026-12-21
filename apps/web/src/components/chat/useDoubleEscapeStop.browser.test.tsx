import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { useDoubleEscapeStop } from "./useDoubleEscapeStop";

const options = { router: false } as const;

function Chat(props: {
  stops: string[];
  canStop?: boolean;
  ownedElsewhere?: boolean;
  menu?: boolean;
  editor?: { usesEscape: boolean };
}) {
  useDoubleEscapeStop({
    enabled: true,
    thread: null,
    canStop: () => props.canStop ?? true,
    ownedElsewhere: () => props.ownedElsewhere ?? false,
    stop: () => void props.stops.push("stop"),
  });
  if (props.editor) {
    const editor = props.editor;
    // Like ProseMirror under the composer: it prevents every Escape and stops the ones it uses.
    const attach = (element: HTMLElement | null) =>
      element?.addEventListener("keydown", (event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        if (editor.usesEscape) event.stopPropagation();
      });
    return <div ref={attach} className="ProseMirror" contentEditable aria-label="Composer" />;
  }
  return props.menu ? (
    <Menu>
      <MenuTrigger>Thread actions</MenuTrigger>
      <MenuPopup>
        <MenuItem>Copy</MenuItem>
      </MenuPopup>
    </Menu>
  ) : (
    <textarea aria-label="Composer" />
  );
}

it("stops on a quick double Escape, once per pair", async () => {
  const stops: string[] = [];
  await using _screen = await render(<Chat stops={stops} />, options);
  await userEvent.click(page.getByRole("textbox", { name: "Composer" }));

  await userEvent.keyboard("{Escape}");
  expect(stops).toEqual([]);
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(stops).toEqual(["stop"]));
  await userEvent.keyboard("{Escape}");
  expect(stops).toEqual(["stop"]);
});

it("does not count the Escape that closes a menu", async () => {
  const stops: string[] = [];
  await using _screen = await render(<Chat stops={stops} menu />, options);
  await userEvent.click(page.getByRole("button", { name: "Thread actions" }));
  await expect.element(page.getByRole("menuitem", { name: "Copy" })).toBeVisible();

  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("menuitem", { name: "Copy" })).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  expect(stops).toEqual([]);
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(stops).toEqual(["stop"]));
});

it("leaves Escape alone with no running turn or when another surface owns it", async () => {
  const stops: string[] = [];
  await using screen = await render(<Chat stops={stops} canStop={false} />, options);
  await userEvent.click(page.getByRole("textbox", { name: "Composer" }));
  await userEvent.keyboard("{Escape}{Escape}");
  await screen.rerender(<Chat stops={stops} ownedElsewhere />);
  await userEvent.keyboard("{Escape}{Escape}");
  expect(stops).toEqual([]);
});

it("counts composer Escapes ProseMirror prevents, but not ones the composer uses", async () => {
  const stops: string[] = [];
  const editor = { usesEscape: true };
  await using _screen = await render(<Chat stops={stops} editor={editor} />, options);
  await userEvent.click(page.getByLabelText("Composer"));

  await userEvent.keyboard("{Escape}{Escape}");
  expect(stops).toEqual([]);
  editor.usesEscape = false;
  await userEvent.keyboard("{Escape}{Escape}");
  await vi.waitFor(() => expect(stops).toEqual(["stop"]));
});

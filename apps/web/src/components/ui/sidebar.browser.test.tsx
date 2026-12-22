import { page, userEvent } from "vite-plus/test/browser";
import { expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { SidebarProvider, SidebarTrigger, useSidebarSetAside } from "./sidebar";

it("restores collapsed and expanded desktop state after remounting", async () => {
  await page.viewport(1280, 800);
  const storageKey = "sidebar_persistence_test";
  localStorage.removeItem(storageKey);
  const layout = () => (
    <SidebarProvider storageKey={storageKey}>
      <SidebarTrigger />
    </SidebarProvider>
  );
  {
    await using screen = await render(layout(), { router: false /* no routes involved */ });
    const trigger = screen.getByRole("button", { name: "Toggle Sidebar" });
    await expect.element(trigger).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(trigger);
    await expect.element(trigger).toHaveAttribute("aria-pressed", "false");
  }
  {
    await using screen = await render(layout(), { router: false /* no routes involved */ });
    const trigger = screen.getByRole("button", { name: "Toggle Sidebar" });
    await expect.element(trigger).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(trigger);
  }
  await using screen = await render(layout(), { router: false /* no routes involved */ });
  await expect
    .element(screen.getByRole("button", { name: "Toggle Sidebar" }))
    .toHaveAttribute("aria-pressed", "true");
  localStorage.removeItem(storageKey);
});

it("sets the sidebar aside for a page without remembering it", async () => {
  await page.viewport(1280, 800);
  const storageKey = "sidebar_aside_test";
  localStorage.removeItem(storageKey);
  const Page = () => {
    useSidebarSetAside();
    return <p>Design</p>;
  };
  const layout = (onPage: boolean) => (
    <SidebarProvider storageKey={storageKey}>
      <SidebarTrigger />
      {onPage ? <Page /> : null}
    </SidebarProvider>
  );
  await using screen = await render(layout(true), { router: false /* no routes involved */ });
  const trigger = screen.getByRole("button", { name: "Toggle Sidebar" });
  await expect.element(trigger).toHaveAttribute("aria-pressed", "false");
  await userEvent.click(trigger);
  await expect.element(trigger).toHaveAttribute("aria-pressed", "true");
  await userEvent.click(trigger);
  await expect.element(trigger).toHaveAttribute("aria-pressed", "false");
  expect(localStorage.getItem(storageKey)).toBeNull();
  await screen.rerender(layout(false));
  await expect.element(trigger).toHaveAttribute("aria-pressed", "true");
  expect(localStorage.getItem(storageKey)).not.toBe("false");
  localStorage.removeItem(storageKey);
});

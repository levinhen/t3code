import { page, userEvent } from "vite-plus/test/browser";
import { expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { SidebarProvider, SidebarTrigger, useSidebar, useSidebarSetAside } from "./sidebar";

function SidebarLayoutProbe() {
  return <p>{useSidebar().isMobile ? "Narrow layout" : "Wide layout"}</p>;
}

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

it("remembers a sidebar opened on one aside key without affecting others or normal pages", async () => {
  await page.viewport(1280, 800);
  const storageKey = "sidebar_keyed_aside_test";
  localStorage.removeItem(storageKey);
  const openKeys = new Set<string>();
  const Canvas = ({ id }: { readonly id: string }) => {
    useSidebarSetAside({
      key: id,
      readOpen: () => openKeys.has(id),
      onOpenChange: (open) => {
        if (open) openKeys.add(id);
        else openKeys.delete(id);
      },
    });
    return <p>{id}</p>;
  };
  const layout = (canvasId: string | null) => (
    <SidebarProvider storageKey={storageKey}>
      <SidebarTrigger />
      {canvasId === null ? null : <Canvas id={canvasId} />}
    </SidebarProvider>
  );
  await using screen = await render(layout("thread-a"), { router: false /* no routes involved */ });
  const trigger = screen.getByRole("button", { name: "Toggle Sidebar" });
  await expect.element(trigger).toHaveAttribute("aria-pressed", "false");

  // User opens the sidebar while on thread-a's canvas.
  await userEvent.click(trigger);
  await expect.element(trigger).toHaveAttribute("aria-pressed", "true");
  expect(openKeys.has("thread-a")).toBe(true);
  expect(localStorage.getItem(storageKey)).toBeNull();

  // Another canvas still hides the sidebar by default.
  await screen.rerender(layout("thread-b"));
  await expect.element(trigger).toHaveAttribute("aria-pressed", "false");

  // Coming back to thread-a reopens the sidebar as remembered.
  await screen.rerender(layout("thread-a"));
  await expect.element(trigger).toHaveAttribute("aria-pressed", "true");

  // Leaving the canvas restores the normal page's open state, keeping thread-a's memory intact.
  await screen.rerender(layout(null));
  await expect.element(trigger).toHaveAttribute("aria-pressed", "true");
  expect(openKeys.has("thread-a")).toBe(true);

  await screen.rerender(layout("thread-a"));
  await expect.element(trigger).toHaveAttribute("aria-pressed", "true");
  localStorage.removeItem(storageKey);
});

it("does not reopen the narrow sidebar after the window was widened", async () => {
  await page.viewport(504, 892);
  await using screen = await render(
    <SidebarProvider>
      <SidebarTrigger />
      <SidebarLayoutProbe />
    </SidebarProvider>,
    { router: false /* no routes involved */ },
  );
  const trigger = screen.getByRole("button", { name: "Toggle Sidebar" });
  await expect.element(trigger).toHaveAttribute("aria-pressed", "false");
  await userEvent.click(trigger);
  await expect.element(trigger).toHaveAttribute("aria-pressed", "true");

  await page.viewport(1440, 900);
  await expect.element(screen.getByText("Wide layout")).toBeVisible();
  await page.viewport(504, 892);
  await expect.element(screen.getByText("Narrow layout")).toBeVisible();
  await expect.element(trigger).toHaveAttribute("aria-pressed", "false");
});

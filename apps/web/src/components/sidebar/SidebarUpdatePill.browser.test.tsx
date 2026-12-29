import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import { getMessages } from "gt-react";
import type { CSSProperties } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import "~/sidebarFooterFit.css";
import { useThreadUndoNotice } from "~/hooks/showThreadUndoNotice";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { act, render, stubGlobal } from "../../../test/render";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { Sidebar, SidebarProvider } from "../ui/sidebar";
import { SidebarChromeFooter } from "./SidebarChrome";
import { SidebarUpdatePill } from "./SidebarUpdatePill";
import type { UpdateEverythingRow, UpdateEverythingRun } from "./updateEverything.logic";
import { setUpdateEverythingRun } from "./updateEverythingRun";

const mocks = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    version: 0,
    isElectron: true,
    update: null as DesktopUpdateState | null,
    hasUpdates: false,
    rows: [] as ReadonlyArray<UpdateEverythingRow>,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    notify: () => {
      mocks.version += 1;
      for (const listener of listeners) listener();
    },
  };
});
vi.mock("../../state/desktopUpdate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/desktopUpdate")>()),
  useDesktopUpdateState: (await import("react")).useSyncExternalStore.bind(
    null,
    mocks.subscribe,
    () => mocks.update,
  ),
}));
vi.mock("../../env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../env")>()),
  get isElectron() {
    return mocks.isElectron;
  },
}));
vi.mock("../../state/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/environments")>()),
  useIssuesSupported: () => true,
}));
vi.mock("../../state/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/environments")>()),
  usePullRequestsSupported: () => true,
  useIssuesSupported: () => true,
}));
vi.mock("./useUpdateEverything", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useUpdateEverything: () => {
      useSyncExternalStore(mocks.subscribe, () => mocks.version);
      return {
        hasUpdates: mocks.hasUpdates,
        summary: "Update everything",
        version: null,
        providerCount: 0,
        rows: mocks.rows,
        machines: [],
        restarts: [],
        uncheckedProvidersNote: null,
      };
    },
  };
});

function nightlyUpdate(releaseNotes: DesktopUpdateState["releaseNotes"]): DesktopUpdateState {
  return {
    enabled: true,
    status: "available",
    channel: "nightly",
    currentVersion: "0.0.50-nightly.1",
    hostArch: "arm64",
    appArch: "arm64",
    runningUnderArm64Translation: false,
    availableVersion: "0.0.50-nightly.2",
    downloadedVersion: null,
    releaseNotes,
    omittedReleaseCount: 0,
    downloadPercent: null,
    checkedAt: null,
    message: null,
    errorContext: null,
    canRetry: false,
  };
}

function setup(
  update: DesktopUpdateState | null,
  {
    isElectron = true,
    hasUpdates = false,
    rows = [],
  }: {
    isElectron?: boolean;
    hasUpdates?: boolean;
    rows?: ReadonlyArray<UpdateEverythingRow>;
  } = {},
) {
  mocks.isElectron = isElectron;
  mocks.update = update;
  mocks.hasUpdates = hasUpdates;
  mocks.rows = rows;
}

describe("SidebarUpdatePill update everything", () => {
  it("checks this app too when it has no update on offer", async () => {
    const upToDate: DesktopUpdateState = {
      ...nightlyUpdate([]),
      status: "up-to-date",
      availableVersion: null,
    };
    const checkForUpdate = vi.fn(async () => ({ checked: true, state: upToDate }));
    using _bridge = stubGlobal("desktopBridge", { checkForUpdate });
    setup(upToDate, { hasUpdates: true });
    await using screen = await render(<SidebarUpdatePill />);
    await userEvent.click(screen.getByRole("button", { name: "Update everything" }));

    await expect.element(page.getByRole("button", { name: "Cancel" })).toBeVisible();
    expect(checkForUpdate).toHaveBeenCalledOnce();
  });

  it("avoids an empty 0-machine table and disables Update when only skipped machines remain", async () => {
    setup(null, {
      hasUpdates: true,
      rows: [
        {
          environmentId: null,
          label: "Remote box",
          app: null,
          skipped: "not connected",
          providers: [],
        },
      ],
    });
    await using screen = await render(<SidebarUpdatePill />);
    await userEvent.click(screen.getByRole("button", { name: "Update everything" }));

    await expect.element(page.getByText("Nothing to update")).toBeVisible();
    await expect.element(page.getByText("1 skipped")).toBeVisible();
    await expect.element(page.getByText("Update 0 machines?")).not.toBeInTheDocument();
    await expect.element(page.getByRole("table")).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Update", exact: true })).toBeDisabled();
  });

  it("still surfaces the update button for remote or provider updates when desktop updates are disabled", async () => {
    const disabled: DesktopUpdateState = {
      ...nightlyUpdate([]),
      enabled: false,
      status: "disabled",
      availableVersion: null,
      message: "Automatic updates on Linux require the AppImage or the .deb package.",
    };
    const checkForUpdate = vi.fn(async () => ({ checked: false, state: disabled }));
    using _bridge = stubGlobal("desktopBridge", { checkForUpdate });
    setup(disabled, { isElectron: true, hasUpdates: true });
    await using screen = await render(<SidebarUpdatePill />);

    const button = screen.getByRole("button", { name: "Update everything" });
    await expect.element(button).toBeVisible();
    await userEvent.click(button);

    await expect.element(page.getByRole("button", { name: "Cancel" })).toBeVisible();
    expect(checkForUpdate).not.toHaveBeenCalled();
  });
});

describe("the sidebar footer at the minimum sidebar width", () => {
  const available = nightlyUpdate([]);
  const run: UpdateEverythingRun = {
    localVersion: "0.0.50-nightly.2",
    phase: "countdown",
    restartAt: 0,
    machines: [],
  };

  /** Every button in the footer row, left to right, with the row's room for them. */
  const footerRow = (container: HTMLElement) => {
    const sidebar = container.querySelector<HTMLElement>("[data-test-sidebar]")!;
    const buttons = [...sidebar.querySelectorAll<HTMLElement>("[data-slot='sidebar-menu'] > li")]
      .map((item) => item.querySelector("button")!.getBoundingClientRect())
      .toSorted((left, right) => left.left - right.left);
    return { sidebar: sidebar.getBoundingClientRect(), buttons };
  };

  const renderFooter = (width: number) =>
    render(
      <AppAtomRegistryProvider>
        <SidebarProvider>
          <div data-test-sidebar="" className="shrink-0 border-r" style={{ width }}>
            <SidebarChromeFooter isElectron />
          </div>
        </SidebarProvider>
      </AppAtomRegistryProvider>,
    );

  it.each<[string, DesktopUpdateState, UpdateEverythingRun | null]>([
    ["available", available, null],
    ["downloading", { ...available, status: "downloading", downloadPercent: 40 }, null],
    [
      "downloaded",
      { ...available, status: "downloaded", downloadedVersion: "0.0.50-nightly.2" },
      null,
    ],
    ["failed", { ...available, status: "error", errorContext: "download", canRetry: true }, null],
    ["running", { ...available, status: "downloaded" }, run],
    ["running a download", { ...available, status: "downloading", downloadPercent: 40 }, run],
  ])("keeps every button inside the sidebar while an update is %s", async (_, update, running) => {
    using _bridge = stubGlobal("desktopBridge", { getLocalEnvironmentBootstraps: () => [] });
    using _run = { [Symbol.dispose]: () => setUpdateEverythingRun(() => null) };
    setup(update);
    setUpdateEverythingRun(() => running);
    await using screen = await renderFooter(208);

    const { sidebar, buttons } = footerRow(screen.container);
    expect(buttons).toHaveLength(6);
    expect(buttons.at(-1)!.right).toBeLessThanOrEqual(sidebar.right - 4);
    expect(buttons[0]!.left).toBeGreaterThanOrEqual(sidebar.left + 4);
    for (const [index, button] of buttons.entries()) {
      expect(button.width).toBeGreaterThanOrEqual(28);
      expect(button.height).toBeGreaterThanOrEqual(28);
      if (index > 0) expect(button.left).toBeGreaterThanOrEqual(buttons[index - 1]!.right);
    }
    const round = buttons.at(-1)!;
    expect(round.width).toBeCloseTo(round.height, 1);
  });

  it("still fits when a machine warning or an undo joins the update", async () => {
    using _bridge = stubGlobal("desktopBridge", { getLocalEnvironmentBootstraps: () => [] });
    using _undo = { [Symbol.dispose]: () => useThreadUndoNotice.setState({ notice: null }) };
    setup(available);
    await using screen = await renderFooter(208);
    const expectFit = () => {
      const { sidebar, buttons } = footerRow(screen.container);
      expect(buttons).toHaveLength(7);
      expect(buttons.at(-1)!.right).toBeLessThanOrEqual(sidebar.right - 4);
      expect(buttons[0]!.left).toBeGreaterThanOrEqual(sidebar.left + 4);
      for (const [index, button] of buttons.entries()) {
        if (index > 0) expect(button.left).toBeGreaterThanOrEqual(buttons[index - 1]!.right - 0.1);
      }
      return buttons;
    };

    const menu = screen.container.querySelector("[data-slot='sidebar-menu']")!;
    const warning = menu.querySelector("li")!.cloneNode(true) as HTMLElement;
    warning.querySelector("button")!.dataset.hostPressure = "cups";
    menu.append(warning);
    for (const button of expectFit()) expect(button.width).toBeGreaterThanOrEqual(28);
    warning.remove();

    await act(() =>
      useThreadUndoNotice.setState({
        notice: { action: "Settled", count: 1, undo: async () => {} },
      }),
    );
    expectFit();
    await expect.element(screen.getByRole("button", { name: /undo/i })).toBeVisible();
  });

  it("leaves a wide sidebar's buttons as they were", async () => {
    using _bridge = stubGlobal("desktopBridge", { getLocalEnvironmentBootstraps: () => [] });
    setup(available);
    await using screen = await renderFooter(256);
    const { sidebar, buttons } = footerRow(screen.container);
    expect(buttons.map((button) => [button.width, button.height])).toEqual(
      Array.from({ length: 6 }, () => [32, 32]),
    );
    expect(buttons.slice(1, 5).map((button, index) => button.left - buttons[index]!.right)).toEqual(
      [4, 4, 4, 4],
    );
    // One pixel of the sidebar is its border.
    expect(sidebar.right - 1 - buttons.at(-1)!.right).toBe(8);
  });
});

describe("SidebarUpdatePill install", () => {
  it("moves the release notes into the install dialog when a screen reader opens it", async () => {
    using _bridge = stubGlobal("desktopBridge", { getLocalEnvironmentBootstraps: () => [] });
    setup({
      ...nightlyUpdate([
        { version: "0.0.50-nightly.2", items: ["Faster sidebar scrolling."], totalItems: 1 },
      ]),
      status: "downloaded",
      downloadedVersion: "0.0.50-nightly.2",
    });
    await using screen = await render(
      <>
        <SidebarUpdatePill />
        <ConfirmDialogHost />
      </>,
    );
    // Already loaded in the running app, where the dialog takes focus right after the press.
    await getMessages();
    await userEvent.tab();
    await expect.element(page.getByText("Faster sidebar scrolling.")).toBeVisible();

    // Screen readers turn Enter into a whole pointer press. Base UI ignores focus moves until its
    // 0 ms pointerdown timer fires, and in the app the dialog takes focus before that.
    const setTimeout = window.setTimeout;
    using _timers = vi
      .spyOn(window, "setTimeout")
      .mockImplementation(((run: () => void, ms?: number) =>
        setTimeout(run, ms || 250)) as typeof window.setTimeout);
    const button = screen.getByRole("button", { name: /restart and install/ }).element();
    button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }));
    button.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, detail: 1 }));
    button.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, detail: 1 }));
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));

    await expect.element(page.getByRole("button", { name: "Confirm" })).toHaveFocus();
    const notes = page.getByText("Faster sidebar scrolling.");
    await expect
      .element(
        page
          .getByRole("region", { name: "Update release notes" })
          .getByText("Faster sidebar scrolling."),
      )
      .toBeVisible();
    await expect.element(notes).toHaveLength(1);
  });
});

describe("SidebarChromeFooter at the narrowest sidebar", () => {
  it.each([
    ["one update button", "up-to-date", 6],
    ["the manual update notice and Update everything", "manual", 7],
  ] as const)("keeps every button inside with %s", async (_, status, count) => {
    await page.viewport(1280, 800);
    setup({ ...nightlyUpdate([]), status }, { hasUpdates: true });
    await using screen = await render(
      <SidebarProvider style={{ "--sidebar-width": "13rem" } as CSSProperties}>
        <Sidebar>
          <SidebarChromeFooter isElectron />
        </Sidebar>
      </SidebarProvider>,
    );
    const last = screen.getByRole("button", { name: "Update everything" });
    await expect.element(last).toBeVisible();
    const footer = last.element().closest('[data-sidebar="footer"]')!;
    expect(footer.querySelectorAll("button")).toHaveLength(count);
    expect(last.element().getBoundingClientRect().right).toBeLessThanOrEqual(
      footer.getBoundingClientRect().right,
    );
  });
});

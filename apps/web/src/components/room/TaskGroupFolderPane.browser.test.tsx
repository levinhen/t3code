import { EnvironmentId, type ProjectEntry } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";

const state = vi.hoisted(() => ({
  entries: [
    { path: "plan.md", kind: "file" },
    { path: "review.md", kind: "file" },
  ] as ReadonlyArray<ProjectEntry>,
  readPaths: [] as Array<string | null>,
}));

vi.mock("../files/useDirectoryEntries", () => ({
  useDirectoryEntries: () => ({
    entries: state.entries,
    load: () => Promise.resolve(),
    refresh: () => {},
    revalidate: () => {},
    ready: true,
    error: null,
    isPending: false,
    loadingDirectories: new Set(),
  }),
}));
vi.mock("~/state/queries", () => ({
  useProjectPathSearch: () => ({
    entries: [],
    isPending: false,
    error: null,
    truncated: false,
    refresh: () => {},
  }),
}));
vi.mock("~/fileContextMenu", () => ({
  useFileContextMenu: () => ({ buildItems: () => [], activate: () => Promise.resolve() }),
}));
vi.mock("~/hooks/useWorkspaceMutationRefresh", () => ({ useWorkspaceMutationRefresh: () => {} }));
vi.mock("~/remoteOpen", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useRemoteOpenResolution: () => ({ isResolved: false, state: { mode: "local-exec" } }),
}));
vi.mock("../files/projectFilesQueryState", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useProjectFileQuery: (_environmentId: string, _cwd: string, path: string | null) => {
    state.readPaths.push(path);
    return {
      data: { contents: "# The plan\n\nShip the folder pane.", truncated: false },
      error: null,
      isPending: false,
      readError: null,
      isNotFile: false,
      isFile: true,
      refresh: () => {},
    };
  },
}));

import { TaskGroupFolderPane } from "./TaskGroupFolderPane";

function findTreeRow(path: string): HTMLElement | null {
  for (const host of document.querySelectorAll("*")) {
    const row = host.shadowRoot?.querySelector<HTMLElement>(`[data-item-path="${path}"]`);
    if (row) return row;
  }
  return null;
}

it("lists the shared folder, reads a note in place, and goes back to the list", async () => {
  await page.viewport(1400, 900);
  const onClose = vi.fn();
  await using screen = await render(
    <TaskGroupFolderPane
      environmentId={EnvironmentId.make("environment-test")}
      folder="/state/task-groups/g1"
      onClose={onClose}
    />,
  );
  await expect.element(screen.getByRole("complementary", { name: "Shared folder" })).toBeVisible();
  await vi.waitFor(() => expect(findTreeRow("plan.md")).not.toBeNull());

  findTreeRow("plan.md")!.click();
  await expect.element(screen.getByRole("heading", { name: "The plan" })).toBeVisible();
  expect(state.readPaths).toContain("/state/task-groups/g1/plan.md");
  await expect.element(screen.getByText("plan.md", { exact: true })).toBeVisible();

  await screen.getByRole("button", { name: "Back to the shared folder" }).click();
  await vi.waitFor(() => expect(findTreeRow("review.md")).not.toBeNull());
  // The file manager opens on the server's host, so an unresolved connection gets no button.
  await expect
    .element(screen.getByRole("button", { name: "Open in file manager" }))
    .not.toBeInTheDocument();

  await screen.getByRole("button", { name: "Close the shared folder" }).click();
  expect(onClose).toHaveBeenCalledOnce();
});

it("says so when the group has saved nothing yet", async () => {
  await page.viewport(1400, 900);
  const saved = state.entries;
  state.entries = [];
  using _restore = { [Symbol.dispose]: () => void (state.entries = saved) };
  await using screen = await render(
    <TaskGroupFolderPane
      environmentId={EnvironmentId.make("environment-test")}
      folder="/state/task-groups/g2"
      onClose={() => {}}
    />,
  );
  await expect.element(screen.getByText("This folder is empty.")).toBeVisible();
});

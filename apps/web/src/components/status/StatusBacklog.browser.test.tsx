import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { type BacklogAddInput, type BacklogItem, BacklogItemId } from "@t3tools/contracts/backlog";
import { EnvironmentId, ProjectId, TaskGroupId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { toastManager } from "../ui/toast";
import { StatusBacklogSection } from "./StatusBacklog";

const state = vi.hoisted(() => ({
  newThread: vi.fn(async (): Promise<unknown> => ({})),
  add: vi.fn(async (_call: unknown) => ({ _tag: "Success" as const, value: {} })),
  removed: null as unknown,
  remove: vi.fn(async (_call: unknown) => ({
    _tag: "Success" as const,
    value: { item: state.removed },
  })),
  setReminder: vi.fn(async (_call: unknown) => ({
    _tag: "Success" as const,
    value: { item: state.removed },
  })),
}));
vi.mock(import("~/hooks/useHandleNewThread"), async (original) => ({
  ...(await original()),
  useNewThreadHandler: (() => state.newThread) as never,
}));
vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: { readonly label: string }) =>
    command.label.endsWith(":add")
      ? state.add
      : command.label.endsWith(":set-reminder")
        ? state.setReminder
        : state.remove) as never,
}));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScopeDenied: () => false,
}));

const environmentId = EnvironmentId.make("environment-backlog");
const project = (id: string, title: string) =>
  ({
    id: ProjectId.make(id),
    environmentId,
    title,
    workspaceRoot: `/repo/${id}`,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  }) as EnvironmentProject;
const web = project("project-web", "web");
const server = project("project-server", "server");
const nowMs = Date.parse("2026-12-17T12:00:00.000Z");

const item: BacklogItem = {
  id: BacklogItemId.make("backlog-1"),
  text: "Export CSV too",
  projectId: web.id,
  taskGroupId: TaskGroupId.make("task-group-exports"),
  sourceThreadId: null,
  createdAt: "2026-12-17T10:00:00.000Z",
};

const unfold = () => page.getByRole("button", { name: /^To start/ }).click();

function Column(props: {
  readonly items?: ReadonlyArray<BacklogItem>;
  readonly addRequest?: string | null;
  readonly onAddRequestDone?: () => void;
}) {
  return (
    <StatusBacklogSection
      items={(props.items ?? []).map((each) => ({ environmentId, item: each }))}
      projects={[web, server]}
      defaultProjectKey={scopedProjectKey(scopeProjectRef(environmentId, web.id))}
      addRequest={props.addRequest ?? null}
      onAddRequestDone={props.onAddRequestDone ?? vi.fn()}
      nowMs={nowMs}
      hasDueReminders={false}
    />
  );
}

it("adds an item under the default project from the + form, and Escape closes it", async () => {
  state.add.mockClear();
  await using _screen = await render(<Column />);

  await expect
    .element(page.getByText("Nothing saved for later. Agents add here when you ask them to."))
    .not.toBeInTheDocument();
  await unfold();
  await expect
    .element(page.getByText("Nothing saved for later. Agents add here when you ask them to."))
    .toBeVisible();
  await page.getByRole("button", { name: "Add to To start" }).click();
  const field = page.getByRole("textbox", { name: "What to start later" });
  await expect.element(field).toHaveFocus();
  await expect.element(page.getByRole("combobox", { name: "Project" })).toHaveTextContent("web");

  await field.fill("Export CSV too");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(state.add).toHaveBeenCalledWith({
      environmentId,
      input: { text: "Export CSV too", projectId: web.id } satisfies BacklogAddInput,
    }),
  );
  await expect.element(field).toHaveValue("");

  await userEvent.keyboard("{Escape}");
  await expect.element(field).not.toBeInTheDocument();
});

it("opens the form on the palette's project and closes through the route", async () => {
  state.add.mockClear();
  const onAddRequestDone = vi.fn();
  await using _screen = await render(
    <Column
      addRequest={scopedProjectKey(scopeProjectRef(environmentId, server.id))}
      onAddRequestDone={onAddRequestDone}
    />,
  );

  await expect.element(page.getByRole("combobox", { name: "Project" })).toHaveTextContent("server");
  await page.getByRole("textbox", { name: "What to start later" }).fill("Rotate the logs");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await vi.waitFor(() =>
    expect(state.add).toHaveBeenCalledWith({
      environmentId,
      input: { text: "Rotate the logs", projectId: server.id },
    }),
  );

  await page.getByRole("button", { name: "Close" }).click();
  expect(onAddRequestDone).toHaveBeenCalledOnce();
});

it("starts an item in a new thread of its task group and takes it off the list", async () => {
  state.newThread.mockClear();
  state.remove.mockClear();
  state.removed = item;
  await using _screen = await render(<Column items={[item]} />);
  await unfold();

  await page.getByRole("button", { name: "Start in a new thread", exact: true }).click();
  await vi.waitFor(() => expect(state.remove).toHaveBeenCalledOnce());
  expect(state.newThread).toHaveBeenCalledWith(scopeProjectRef(environmentId, web.id), {
    prompt: "Export CSV too",
    taskGroupId: item.taskGroupId,
  });
  expect(state.remove).toHaveBeenCalledWith({ environmentId, input: { id: item.id } });
});

it("removes an item with an Undo that saves it again", async () => {
  state.add.mockClear();
  state.remove.mockClear();
  state.removed = item;
  const addToast = vi.spyOn(toastManager, "add");
  await using _screen = await render(<Column items={[item]} />);
  await unfold();

  await page.getByRole("button", { name: "Remove from To start" }).click();
  await vi.waitFor(() => expect(addToast).toHaveBeenCalledOnce());
  const toast = addToast.mock.calls[0]![0] as {
    readonly title?: unknown;
    readonly actionProps?: { readonly onClick?: () => void };
  };
  expect(toast.title).toBe("Removed from To start");
  toast.actionProps?.onClick?.();
  await vi.waitFor(() =>
    expect(state.add).toHaveBeenCalledWith({
      environmentId,
      input: {
        text: item.text,
        projectId: item.projectId,
        taskGroupId: item.taskGroupId,
        sourceThreadId: null,
      },
    }),
  );
  addToast.mockRestore();
});

it("keeps an item whose project is gone removable but not startable", async () => {
  await using _screen = await render(
    <Column items={[{ ...item, projectId: ProjectId.make("project-gone") }]} />,
  );
  await unfold();

  await expect.element(page.getByText("Project not found")).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Start in a new thread", exact: true }))
    .not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "Remove from To start" })).toBeVisible();
});

it("sets a reminder from the row's menu, with an Undo back to none", async () => {
  state.setReminder.mockClear();
  state.removed = item;
  const addToast = vi.spyOn(toastManager, "add");
  await using _screen = await render(<Column items={[item]} />);
  await unfold();

  await page.getByRole("button", { name: "Remind me" }).click();
  await page.getByRole("menuitem").first().click();
  await vi.waitFor(() => expect(state.setReminder).toHaveBeenCalledOnce());
  const call = state.setReminder.mock.calls[0]![0] as {
    readonly input: { readonly id: string; readonly remindAt: string | null };
  };
  expect(call.input.id).toBe(item.id);
  expect(Date.parse(call.input.remindAt ?? "")).toBeGreaterThan(nowMs);

  await vi.waitFor(() => expect(addToast).toHaveBeenCalledOnce());
  const toast = addToast.mock.calls[0]![0] as {
    readonly actionProps?: { readonly onClick?: () => void };
  };
  toast.actionProps?.onClick?.();
  await vi.waitFor(() =>
    expect(state.setReminder).toHaveBeenLastCalledWith({
      environmentId,
      input: { id: item.id, remindAt: null },
    }),
  );
  addToast.mockRestore();
});

it("marks a reminder that has come and clears it from the menu", async () => {
  state.setReminder.mockClear();
  const due = { ...item, remindAt: "2026-12-17T11:00:00.000Z" };
  state.removed = due;
  await using screen = await render(<Column items={[due]} />);
  await unfold();

  await expect
    .poll(() =>
      screen.container
        .querySelector("[data-backlog-reminder]")
        ?.getAttribute("data-backlog-reminder"),
    )
    .toBe("due");
  await page.getByRole("button", { name: "Remind me" }).click();
  await page.getByRole("menuitem", { name: "Clear reminder" }).click();
  await vi.waitFor(() =>
    expect(state.setReminder).toHaveBeenCalledWith({
      environmentId,
      input: { id: due.id, remindAt: null },
    }),
  );
});

import { EnvironmentId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { SecretRequestAnswerInput } from "@t3tools/contracts/secretRequest";
import { SecretVaultEntryId } from "@t3tools/contracts/secretVault";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import "~/index.css";
import { SecretRequestCard } from "./SecretRequestCard";

const answered: Array<SecretRequestAnswerInput> = [];

// The card reads the vault for tag suggestions and answers through the server; both are stubs here.
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand:
    () =>
    async ({ input }: { readonly input: SecretRequestAnswerInput }) => {
      answered.push(input);
      return { _tag: "Success", value: undefined };
    },
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({
    data: {
      storage: "keychain",
      entries: [
        {
          id: SecretVaultEntryId.make("sv_1"),
          key: "STAGING_ADMIN",
          customKey: false,
          tags: ["staging", "admin"],
          createdAt: "2026-11-30T00:00:00.000Z",
          updatedAt: "2026-11-30T00:00:00.000Z",
        },
      ],
    },
    error: null,
    failure: null,
    isPending: false,
    refresh: () => undefined,
  }),
}));
vi.mock("@effect/atom-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@effect/atom-react")>()),
  // The session may save secrets.
  useAtomValue: () => true,
}));

const item = {
  id: TurnItemId.make("turn-item:secret-request:vault"),
  threadId: ThreadId.make("thread-vault"),
  runId: RunId.make("run-vault"),
  type: "secret_request",
  label: "staging QA password",
  reason: "Signs in the QA account to check the checkout flow.",
  delivery: "file",
  vault: { tags: ["staging", "qa", "password"] },
  secretStatus: "pending",
} as never;

it("opens the add form for a search that found nothing, and answers with the added secret", async () => {
  await using screen = await render(
    <SecretRequestCard environmentId={EnvironmentId.make("env")} item={item} visibility="local" />,
  );
  // The dialog opens without a click, with the query's words as tags.
  await expect.element(page.getByText("Add a secret for the agent")).toBeVisible();
  for (const tag of ["staging", "qa", "password"]) {
    await expect.element(page.getByText(tag, { exact: true })).toBeVisible();
  }
  await expect
    .element(page.getByLabelText("Key (optional)"))
    .toHaveAttribute("placeholder", "STAGING_QA_PASSWORD");
  // Tags already in use are offered.
  await expect.element(page.getByRole("button", { name: "admin" })).toBeVisible();

  await userEvent.type(page.getByLabelText("Value"), "hunter2");
  await userEvent.click(page.getByRole("button", { name: "Give to agent" }));
  expect(answered).toEqual([
    {
      threadId: "thread-vault",
      turnItemId: "turn-item:secret-request:vault",
      answer: {
        type: "vault",
        secret: "hunter2",
        tags: ["staging", "qa", "password"],
        keep: true,
      },
    },
  ]);
  // The dialog closes; the card stays in the thread until the agent's run records the answer.
  await expect.element(page.getByText("Add a secret for the agent")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Add secret" })).toBeVisible();
});

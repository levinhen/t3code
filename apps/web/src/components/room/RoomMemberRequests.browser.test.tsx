import type { PendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";

const state = vi.hoisted(() => ({
  respond: vi.fn(),
  requests: new Map<string, unknown>(),
}));

vi.mock("../../state/session", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useEnvironmentScope: () => true,
}));
vi.mock("../../state/use-atom-command", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useAtomCommand: () => state.respond,
}));
vi.mock("../../state/use-orchestration-command", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useOrchestrationCommand: () => state.respond,
}));
vi.mock("../../state/threads", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../state/threads")>();
  return {
    ...original,
    environmentThreadDetails: {
      ...original.environmentThreadDetails,
      pendingRequestsAtom: (ref: { readonly threadId: string }) => state.requests.get(ref.threadId),
    },
  };
});

import { RoomMemberRequests } from "./RoomMemberRequests";

const environmentId = EnvironmentId.make("environment");
const codex = ThreadId.make("thread-codex");
const claude = ThreadId.make("thread-claude");

it("answers a member's approval and question from the room", async () => {
  state.respond.mockReset();
  state.respond.mockResolvedValue(AsyncResult.success(undefined));
  state.requests.set(
    codex,
    Atom.make<PendingThreadRequests | null>({
      approvals: [
        {
          requestId: RuntimeRequestId.make("approval"),
          requestKind: "command",
          detail: "pnpm test",
          createdAt: "2026-12-01T00:00:00.000Z",
          responseCapability: "live",
        },
      ],
      userInputs: [],
    }),
  );
  state.requests.set(
    claude,
    Atom.make<PendingThreadRequests | null>({
      approvals: [],
      userInputs: [
        {
          requestId: RuntimeRequestId.make("question"),
          createdAt: "2026-12-01T00:00:00.000Z",
          responseCapability: "live",
          dismissible: true,
          questions: [
            {
              id: "pick",
              header: "Package",
              question: "Which package manager?",
              options: [
                { label: "pnpm", description: "Use pnpm" },
                { label: "npm", description: "Use npm" },
              ],
              multiSelect: false,
            },
          ],
        },
      ],
    }),
  );
  await using screen = await render(
    <RoomMemberRequests
      environmentId={environmentId}
      canOperate
      members={[
        { threadId: codex, name: "GPT 6.2 h", pendingApproval: true, pendingQuestion: false },
        { threadId: claude, name: "Opus 5.5 xh", pendingApproval: false, pendingQuestion: true },
        {
          threadId: ThreadId.make("thread-idle"),
          name: "Idle",
          pendingApproval: false,
          pendingQuestion: false,
        },
      ]}
    />,
  );
  await expect.element(screen.getByText("pnpm test")).toBeVisible();
  await screen.getByRole("button", { name: "Approve", exact: true }).click();
  expect(state.respond).toHaveBeenCalledWith({
    environmentId,
    input: {
      threadId: codex,
      requestId: RuntimeRequestId.make("approval"),
      decision: expect.anything(),
    },
  });

  await expect.element(screen.getByText("Which package manager?")).toBeVisible();
  await userEvent.click(screen.getByText("pnpm", { exact: true }));
  await vi.waitFor(() =>
    expect(state.respond).toHaveBeenCalledWith({
      environmentId,
      input: {
        threadId: claude,
        requestId: RuntimeRequestId.make("question"),
        answers: { pick: "pnpm" },
      },
    }),
  );
});

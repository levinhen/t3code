import type { UserInputTranslation } from "@t3tools/client-runtime/state/turn-translation";
import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import type { PendingUserInput } from "../../session-logic";
import { ComposerPendingUserInputPanel } from "./ComposerPendingUserInputPanel";

const untranslated = Atom.make(
  AsyncResult.success<UserInputTranslation>({ translator: undefined, translations: new Map() }),
);
const translated = Atom.make(
  AsyncResult.success<UserInputTranslation>({
    translator: "Google Translate",
    translations: new Map([
      ["Rollout", "发布"],
      ["How should this ship?", "这个应该怎么发布？"],
      ["Incremental", "逐步"],
      ["One module at a time", "一次一个模块"],
    ]),
  }),
);
const requested: Array<ReadonlyArray<string>> = [];

vi.mock(import("../../state/turnTranslation"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    threadAutoTranslateAtom: () => Atom.make(false),
    turnTranslation: {
      ...actual.turnTranslation,
      translate: { ...actual.turnTranslation.translate, permissionAtom: () => Atom.make(true) },
      userInputAtom: (_environmentId, _targetLocale, texts) => {
        if (texts.length === 0) return untranslated;
        requested.push(texts);
        return translated;
      },
    },
  };
});

const prompt: PendingUserInput = {
  requestId: RuntimeRequestId.make("question-translation"),
  createdAt: "2026-12-10T00:00:00.000Z",
  dismissible: false,
  responseCapability: "live",
  questions: [
    {
      id: "question",
      header: "Rollout",
      question: "How should this ship?",
      options: [{ label: "Incremental", description: "One module at a time" }],
      multiSelect: true,
    },
  ],
};

it("shows the question translated in place and still answers with the agent's option", async () => {
  const onToggleOption = vi.fn();
  await using screen = await render(
    <ComposerPendingUserInputPanel
      pendingUserInputs={[prompt]}
      cwd={undefined}
      threadRef={{ environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") }}
      respondingRequestIds={[]}
      answers={{}}
      questionIndex={0}
      onToggleOption={onToggleOption}
      onAdvance={vi.fn()}
      onDismiss={vi.fn()}
    />,
  );
  await expect.element(screen.getByText("How should this ship?")).toBeVisible();
  expect(requested).toEqual([]);

  await screen.getByRole("button", { name: "Translate the question" }).click();

  expect(requested).toEqual([
    ["Rollout", "How should this ship?", "Incremental", "One module at a time"],
  ]);
  await expect.element(screen.getByText("这个应该怎么发布？")).toBeVisible();
  await expect.element(screen.getByText("发布", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("一次一个模块")).toBeVisible();
  await expect.element(screen.getByText("Translated by Google Translate")).toBeVisible();
  await expect.element(screen.getByText("How should this ship?")).not.toBeInTheDocument();
  // The header row collapses the card on click; the translate button must not.
  await expect.element(screen.getByRole("button", { name: /逐步/ })).toBeVisible();

  await screen.getByRole("button", { name: /逐步/ }).click();
  expect(onToggleOption).toHaveBeenCalledWith("question", "Incremental");

  await screen.getByRole("button", { name: "Show the original question" }).click();
  await expect.element(screen.getByText("How should this ship?")).toBeVisible();
  await expect.element(screen.getByText("Translated by Google Translate")).not.toBeInTheDocument();
});

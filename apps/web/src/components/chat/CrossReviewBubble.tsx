import { useAtomValue } from "@effect/atom-react";
import { formatComposerModelMention } from "@t3tools/client-runtime/composer-model-mentions";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  CROSS_REVIEW_MESSAGE_ID_PREFIX,
  crossReviewOffer,
  crossReviewSelection,
  defaultCrossReviewer,
  modelVendor,
} from "@t3tools/client-runtime/state/cross-review";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { createModelSelection } from "@t3tools/shared/model";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react";
import { ScanSearchIcon } from "lucide-react";
import { useState } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { cn, randomUUID } from "../../lib/utils";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import {
  getDefaultProviderInstanceModel,
  isProviderInstancePickerReady,
  providerInstanceEntriesFor,
} from "../../providerInstances";
import { recordBehavior } from "../../state/behaviorLog";
import {
  useQuietThreadProjection,
  useQuietThreadShell,
  useThreadCheckpointSummaries,
} from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { DEFAULT_INTERACTION_MODE } from "../../types";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { ComposerBanner } from "./ComposerBanner";
import { ComposerEffortColumn, describeComposerEffort } from "./ComposerModelEffort";
import { ProviderModelPicker } from "./ProviderModelPicker";
import type { TraitsSelectionInput } from "./TraitsPicker";

const REVIEWERS_STORAGE_KEY = "t3code:cross-reviewers:v1";
/** The reviewer the user picked, by the vendor whose work it reviews. */
const PickedReviewers = Schema.Record(Schema.String, ModelSelection);
const NO_PICKED_REVIEWERS: typeof PickedReviewers.Type = {};

/** On the composer's top edge: has another vendor's model review what this thread changed. */
export function CrossReviewBubble(props: { readonly threadRef: ScopedThreadRef }) {
  const shell = useQuietThreadShell(props.threadRef);
  const thread = useQuietThreadProjection(props.threadRef);
  const checkpoints = useThreadCheckpointSummaries(props.threadRef);
  if (
    shell === null ||
    thread === null ||
    shell.settledOverride === "settled" ||
    !isListedThreadLineage(shell.lineage)
  ) {
    return null;
  }
  const offer = crossReviewOffer(thread.projection, checkpoints);
  return offer === null ? null : (
    <OfferedReview {...props} shell={shell} afterTurn={offer === "after-turn"} />
  );
}

function OfferedReview(props: {
  readonly threadRef: ScopedThreadRef;
  readonly shell: NonNullable<ReturnType<typeof useQuietThreadShell>>;
  readonly afterTurn: boolean;
}) {
  const { afterTurn, shell, threadRef } = props;
  const { environmentId, threadId } = threadRef;
  const gt = useGT();
  const m = useMessages();
  const settings = useEnvironmentSettings(environmentId);
  const providers = useAtomValue(serverEnvironment.configValueAtom(environmentId))?.providers ?? [];
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const [picked, setPicked] = useLocalStorage(
    REVIEWERS_STORAGE_KEY,
    NO_PICKED_REVIEWERS,
    PickedReviewers,
  );
  const [requesting, setRequesting] = useState(false);

  const instanceEntries = providerInstanceEntriesFor(providers, settings, shell.projectId);
  const author = shell.modelSelection;
  const authorVendor = modelVendor(
    instanceEntries.find((entry) => entry.instanceId === author.instanceId)?.driverKind ?? "",
    author.model,
  );
  const readyEntries = instanceEntries.filter(isProviderInstancePickerReady);
  const capabilitiesOf = (instanceId: ProviderInstanceId, model: string) =>
    readyEntries
      .find((entry) => entry.instanceId === instanceId)
      ?.models.find((candidate) => candidate.slug === model)?.capabilities;
  const defaultReviewer = defaultCrossReviewer(
    authorVendor,
    readyEntries.flatMap((entry) => {
      const model = getDefaultProviderInstanceModel(providers, entry.instanceId);
      return model === undefined
        ? []
        : [
            {
              instanceId: entry.instanceId,
              driver: entry.driverKind,
              model,
              capabilities: capabilitiesOf(entry.instanceId, model),
            },
          ];
    }),
  );
  const pickedReviewer = picked[authorVendor];
  const reviewer =
    pickedReviewer !== undefined &&
    readyEntries.some((entry) => entry.instanceId === pickedReviewer.instanceId)
      ? pickedReviewer
      : defaultReviewer;
  const reviewerEntry = readyEntries.find((entry) => entry.instanceId === reviewer?.instanceId);
  if (reviewer === null || reviewerEntry === undefined) return null;

  const pickReviewer = (selection: ModelSelection) =>
    setPicked((current) => ({ ...current, [authorVendor]: selection }));
  const traits: TraitsSelectionInput = {
    provider: reviewerEntry.driverKind,
    instanceId: reviewer.instanceId,
    model: reviewer.model,
    models: reviewerEntry.models,
    modelOptions: reviewer.options,
    allowPromptInjectedEffort: false,
    onModelOptionsChange: (options) =>
      pickReviewer(createModelSelection(reviewer.instanceId, reviewer.model, options)),
  };
  const reviewerName =
    reviewerEntry.models.find((model) => model.slug === reviewer.model)?.name ?? reviewer.model;
  const effort = describeComposerEffort(traits, "label", "xs", m);

  const requestReview = async () => {
    const model = formatComposerModelMention(reviewer.instanceId, reviewer.model);
    // Exact, because agents read the mention's `instance/model` as one model name.
    const target = `\`${JSON.stringify({
      providerInstanceId: reviewer.instanceId,
      model: reviewer.model,
      // An empty object would clear the model's default effort.
      ...(reviewer.options?.length
        ? { options: Object.fromEntries(reviewer.options.map(({ id, value }) => [id, value])) }
        : {}),
    })}\``;
    // Translated, though an agent reads it: it stands in the thread as the user's own message,
    // and the agent answers in its language.
    const text = [
      gt`Have ${{ model }} review the changes you made in this thread.`,
      "",
      `- ${gt`Send it as a sub with t3_dispatch, target ${{ target }}. Don't review them yourself.`}`,
      `- ${gt`In scope: everything you changed in this thread, committed or not, except what an earlier review covered. Changes others made in the same folder are out. Give the folder, the files or commits, and the problem you set out to solve, but not your own verdict.`}`,
      `- ${gt`The reviewer only reports problems. It edits nothing.`}`,
      `- ${gt`When it reports back, check each finding against the code. You don't have to accept them all: fix real problems and skip what is optional. Then list each finding, whether you took it, and why.`}`,
    ].join("\n");
    setRequesting(true);
    recordBehavior("cross_review.requested", {
      thread: threadRef,
      data: {
        author: authorVendor,
        reviewer: `${reviewer.instanceId}/${reviewer.model}`.slice(0, 200),
        afterTurn,
        picked: reviewer === pickedReviewer,
      },
    });
    const result = await startTurn({
      environmentId,
      input: {
        threadId,
        message: {
          messageId: MessageId.make(`${CROSS_REVIEW_MESSAGE_ID_PREFIX}${randomUUID()}`),
          role: "user",
          text,
          attachments: [],
        },
        runtimeMode: shell.runtimeMode,
        interactionMode: DEFAULT_INTERACTION_MODE,
        dispatchMode: "queue",
      },
    });
    // On success the message in the thread takes this bubble away.
    if (result._tag !== "Failure") return;
    setRequesting(false);
    if (isAtomCommandInterrupted(result)) return;
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`Could not ask for a review`,
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`An error occurred.`,
      }),
    );
  };

  const label = afterTurn
    ? gt({
        context: "composer button: queue a review for when the running turn ends",
      })`Review when done`
    : gt({ context: "composer button: have another model review the changes" })`Review changes`;
  return (
    <ComposerBanner.Root
      density="comfortable"
      width="content"
      data-cross-review-bubble
      detached
      // Floats, but stands in the banner row: only "attached" keeps the composer's frame off that row.
      data-composer-banner-surface="attached"
      className={cn(
        "mb-[calc(1rem+1px+0.375rem)] flex-initial py-0.5 before:rounded-full",
        // Gives way to the Stash and Next tabs: narrow composers drop the effort, then cut the name.
        "@max-lg/composer-surface:[&_[data-chat-provider-model-picker-label]~*]:hidden",
        // Beside a notice only the reviewer's icon stays; narrow composers leave the notice the row.
        "[&:has(+:not(:empty))_[data-chat-provider-model-picker-icon]~*]:hidden",
        "@max-lg/composer-surface:[&:has(+:not(:empty))]:hidden",
      )}
    >
      <div className="flex min-w-0 items-center gap-0.5">
        <SharedTooltipTrigger
          label={
            afterTurn
              ? gt`Have ${{ model: reviewerName }} review this thread's changes when this turn ends`
              : gt`Have ${{ model: reviewerName }} review this thread's changes`
          }
          render={
            <ComposerBanner.Row
              render={<button type="button" disabled={requesting} />}
              className="w-auto shrink-0 rounded-full! disabled:opacity-64"
              // Keeps the composer focused.
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => void requestReview()}
            />
          }
        >
          <ComposerBanner.Icon>
            <ScanSearchIcon />
          </ComposerBanner.Icon>
          <ComposerBanner.Content className="pe-1.5 whitespace-nowrap">
            {label}
          </ComposerBanner.Content>
        </SharedTooltipTrigger>
        <ProviderModelPicker
          environmentId={environmentId}
          activeInstanceId={reviewer.instanceId}
          model={reviewer.model}
          lockedProvider={null}
          instanceEntries={instanceEntries}
          modelOptionsByInstance={getCustomModelOptionsByInstance(
            settings,
            providers,
            reviewer.instanceId,
            reviewer.model,
          )}
          isComposerOwned
          size="xs"
          disabled={requesting}
          settingLabel={gt`Choose the reviewer`}
          triggerClassName="rounded-full"
          triggerSuffix={effort.suffix}
          triggerDetail={effort.detail}
          effortColumn={<ComposerEffortColumn traits={traits} />}
          onInstanceModelChange={(instanceId, model) => {
            if (instanceId === reviewer.instanceId && model === reviewer.model) return;
            pickReviewer(
              crossReviewSelection(instanceId, model, capabilitiesOf(instanceId, model)),
            );
          }}
        />
      </div>
    </ComposerBanner.Root>
  );
}

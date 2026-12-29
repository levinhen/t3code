import { EnvironmentId, MessageId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { collectAssistantCitations } from "@t3tools/shared/assistantCitations";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { useComposerDraftStore } from "../../composerDraftStore";
import { responseContextRecord } from "../../lib/composerContextRecords";
import { deliverQuote } from "./QuoteElsewhere";

const environmentId = EnvironmentId.make("environment-local");
const target = scopeThreadRef(environmentId, ThreadId.make("thread-target"));
const citation = {
  version: 1 as const,
  environmentId,
  threadId: ThreadId.make("thread-source"),
  messageId: MessageId.make("message-1"),
  text: "the keychain was locked",
  start: 10,
  end: 33,
  prefix: "Cause: ",
  suffix: " when it ran",
};

beforeEach(() => {
  useComposerDraftStore.setState({
    draftsByThreadKey: {},
    draftThreadsByThreadKey: {},
    logicalProjectDraftThreadKeyByLogicalProjectKey: {},
  });
});

describe("deliverQuote", () => {
  it("puts the quote in an empty draft and after text the user already wrote", () => {
    deliverQuote(target, { kind: "citation", citation });
    const first = useComposerDraftStore.getState().getComposerDraft(target)?.prompt ?? "";
    expect(collectAssistantCitations(first).map((match) => match.citation)).toEqual([citation]);

    useComposerDraftStore.getState().setPrompt(target, "Look at this:  ");
    deliverQuote(target, { kind: "citation", citation });
    const second = useComposerDraftStore.getState().getComposerDraft(target)?.prompt ?? "";
    expect(second.startsWith("Look at this:\n\n[Assistant quote](")).toBe(true);
  });

  it("hands a whole response over as the target draft's reply", () => {
    const response = responseContextRecord({
      citation,
      itemId: TurnItemId.make("item-1"),
      subagents: [],
    });
    deliverQuote(target, { kind: "response", response });
    expect(useComposerDraftStore.getState().getComposerDraft(target)?.replyTo).toEqual(response);
  });
});

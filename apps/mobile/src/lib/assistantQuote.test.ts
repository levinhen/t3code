import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import { EnvironmentId, MessageId, ProjectId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import {
  formatComposerContextReference,
  projectComposerContextForProvider,
} from "@t3tools/shared/composerContextReferences";
import { describe, expect, it } from "vite-plus/test";

import {
  appendQuoteToDraft,
  quoteSource,
  quoteTargetThreads,
  responseContextRecord,
} from "./assistantQuote";
import { referencedComposerContext } from "./composerContext";

const environmentId = EnvironmentId.make("env");
const threadId = ThreadId.make("source");

function citation(text: string): AssistantCitation {
  return {
    version: 1,
    environmentId,
    threadId,
    messageId: MessageId.make("message"),
    text,
    start: 0,
    end: text.length,
    prefix: "",
    suffix: "",
  };
}

describe("responseContextRecord", () => {
  it("keys the record by message and labels it with the opening", () => {
    const record = responseContextRecord(citation("The fix is in place."), TurnItemId.make("item"));
    expect(record).toMatchObject({
      kind: "response",
      contextId: "response_message",
      label: "The fix is in place.",
      itemId: "item",
    });
    expect(quoteSource({ kind: "response", response: record })).toEqual({
      environmentId,
      threadId,
    });
  });

  it("survives as a draft chip and reaches another thread's agent as a pointer", () => {
    const record = responseContextRecord(citation("The fix is in place."), TurnItemId.make("item"));
    const text = `${formatComposerContextReference(record)} Review this.`;
    const context = referencedComposerContext(text, { version: 1, records: [record] });
    expect(context?.records).toEqual([record]);
    const sent = projectComposerContextForProvider({
      text,
      records: context?.records ?? [],
      threadId: "target",
    });
    expect(sent).toContain("another agent wrote in another T3 thread");
    expect(sent).toContain('"itemId":"item"');
  });

  it("does not cut an emoji in half at the label limit", () => {
    const text = `${"a".repeat(63)}😀 and more`;
    const { label } = responseContextRecord(citation(text), TurnItemId.make("item"));
    expect(label).toBe("a".repeat(63));
  });
});

describe("appendQuoteToDraft", () => {
  it("starts an empty draft with the quote, ready to type after", () => {
    expect(appendQuoteToDraft("", "[quote](x)")).toBe("[quote](x) ");
    expect(appendQuoteToDraft("  \n", "[quote](x)")).toBe("[quote](x) ");
  });

  it("puts the quote in its own paragraph after what the user wrote", () => {
    expect(appendQuoteToDraft("Look at this  \n", "[quote](x)")).toBe(
      "Look at this\n\n[quote](x) ",
    );
  });
});

describe("quoteTargetThreads", () => {
  const lineage = {
    parentThreadId: null,
    relationshipToParent: null,
    rootThreadId: threadId,
  };
  const thread = (
    id: string,
    overrides: Partial<{
      environmentId: EnvironmentId;
      title: string;
      archivedAt: string | null;
      updatedAt: string;
      lineage: typeof lineage & { readonly sideChat?: boolean };
    }> = {},
  ) => ({
    environmentId,
    id: ThreadId.make(id),
    projectId: ProjectId.make(id === "other-project" ? "web" : "app"),
    title: id,
    archivedAt: null,
    updatedAt: "2026-12-01T00:00:00.000Z",
    lineage,
    ...overrides,
  });
  const threads = [
    thread("source"),
    thread("older", { updatedAt: "2026-11-01T00:00:00.000Z" }),
    thread("newer", { updatedAt: "2026-12-10T00:00:00.000Z" }),
    thread("archived", { archivedAt: "2026-12-02T00:00:00.000Z" }),
    thread("remote", { environmentId: EnvironmentId.make("remote") }),
    thread("side", { lineage: { ...lineage, sideChat: true } }),
    thread("other-project"),
  ];
  const projectTitle = (candidate: (typeof threads)[number]) =>
    candidate.projectId === ProjectId.make("web") ? "Website" : "App";

  it("lists the source machine's open listed threads, newest first, without the source", () => {
    expect(
      quoteTargetThreads(threads, { environmentId, threadId }, "", projectTitle).map(
        (candidate) => candidate.id,
      ),
    ).toEqual(["newer", "other-project", "older"]);
  });

  it("matches the title or the project name", () => {
    const ids = (query: string) =>
      quoteTargetThreads(threads, { environmentId, threadId }, query, projectTitle).map(
        (candidate) => candidate.id,
      );
    expect(ids("  OLD ")).toEqual(["older"]);
    expect(ids("website")).toEqual(["other-project"]);
  });
});

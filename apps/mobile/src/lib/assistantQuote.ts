import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import type { TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { ResponseContextRecord } from "@t3tools/contracts/composerContext";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import { splitsSurrogatePair } from "@t3tools/shared/assistantCitations";
import {
  sanitizeComposerContextLabel,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";

export type QuoteElsewhereTarget = "new-thread" | "thread";

/** An excerpt to quote, or a whole response to point at. */
export type QuotePayload =
  | { readonly kind: "citation"; readonly citation: AssistantCitation }
  | { readonly kind: "response"; readonly response: ResponseContextRecord };

export function quoteSource(payload: QuotePayload): ScopedThreadRef {
  const { environmentId, threadId } =
    payload.kind === "citation" ? payload.citation : payload.response.citation;
  return { environmentId, threadId };
}

const RESPONSE_LABEL_MAX_CHARS = 64;

/** The record web's reply builds, so a chip from either client points at the same response. */
export function responseContextRecord(
  citation: AssistantCitation,
  itemId: TurnItemId,
): ResponseContextRecord {
  const end = splitsSurrogatePair(citation.text, RESPONSE_LABEL_MAX_CHARS)
    ? RESPONSE_LABEL_MAX_CHARS - 1
    : RESPONSE_LABEL_MAX_CHARS;
  return {
    version: 1,
    kind: "response",
    contextId: toKindScopedComposerContextId("response", citation.messageId),
    label: sanitizeComposerContextLabel(citation.text.slice(0, end), "response"),
    citation,
    itemId,
  };
}

/** The draft with the quote after anything the user already wrote, ready to type after. */
export function appendQuoteToDraft(text: string, quote: string): string {
  return text.trim() ? `${text.trimEnd()}\n\n${quote} ` : `${quote} `;
}

/** Open threads on the source's machine a quote can go to, newest first. */
export function quoteTargetThreads<
  T extends Pick<
    EnvironmentThreadShell,
    "environmentId" | "id" | "projectId" | "title" | "archivedAt" | "updatedAt" | "lineage"
  >,
>(
  threads: ReadonlyArray<T>,
  source: ScopedThreadRef,
  query: string,
  projectTitle: (thread: T) => string | undefined,
): T[] {
  const needle = query.trim().toLocaleLowerCase();
  return threads
    .filter(
      (thread) =>
        thread.environmentId === source.environmentId &&
        thread.id !== source.threadId &&
        thread.archivedAt === null &&
        isListedThreadLineage(thread.lineage) &&
        `${thread.title} ${projectTitle(thread) ?? ""}`.toLocaleLowerCase().includes(needle),
    )
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

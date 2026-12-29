import type { EnvironmentId, MessageId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import {
  collectComposerContextReferences,
  formatComposerContextReference,
} from "@t3tools/shared/composerContextReferences";
import * as Haptics from "expo-haptics";
import { type M, msg, T, useGT, useMessages } from "gt-react-native";
import { createContext, use, useRef, useState, type ReactNode } from "react";
import { Platform, ScrollView, View, type ColorValue, type TextInputInstance } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListSection } from "../../components/ui/ListSection";
import { Menu } from "../../components/ui/Menu";
import { SearchField } from "../../components/ui/SearchField";
import { Sheet } from "../../components/ui/Sheet";
import { mobileAssistantMessageOpening } from "../../lib/assistantCitationSelection";
import {
  appendQuoteToDraft,
  quoteSource,
  quoteTargetThreads,
  responseContextRecord,
  type QuotePayload,
} from "../../lib/assistantQuote";
import { assistantCitationDraftWithinLimit } from "../../lib/composerContext";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { appAtomRegistry } from "../../state/atom-registry";
import { useProjects, useVisibleThreadShells } from "../../state/entities";
import { useThreadSearch } from "../../state/queries";
import { environmentThreadShells } from "../../state/threads";
import {
  createNewTaskDraft,
  getComposerDraftSnapshot,
  insertComposerDraftContext,
  rememberComposerDraftSelection,
  setComposerDraftText,
} from "../../state/use-composer-drafts";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { setNewTaskGroupChoice } from "./new-task-group-choice";

interface QuoteElsewhere {
  /** A new thread in the source's project and task group, its draft holding the quote. */
  readonly toNewThread: (payload: QuotePayload) => void;
  readonly pickThread: (payload: QuotePayload) => void;
  /** Appends to that thread's draft, then opens it. */
  readonly toThread: (
    payload: QuotePayload,
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) => void;
}

/** Null where quotes cannot leave the thread, which hides the entry points. */
export const QuoteElsewhereContext = createContext<QuoteElsewhere | null>(null);

// A picked list renders as plain rows; searching reaches the rest.
const PICKER_ROW_LIMIT = 50;

/**
 * Adds the quote to a draft: an excerpt after what the user wrote, a whole response as a chip in
 * front, as web sends a reply. False when the draft cannot take it; the user has been told.
 */
function deliverQuote(draftKey: string, payload: QuotePayload, m: M): boolean {
  const { text } = getComposerDraftSnapshot(draftKey);
  if (payload.kind === "response") {
    const { response } = payload;
    const present = collectComposerContextReferences(text).some(
      (reference) => reference.contextId === response.contextId,
    );
    if (present) return true;
    const inserted = insertComposerDraftContext(
      draftKey,
      {
        text: formatComposerContextReference(response),
        context: { version: 1, records: [response] },
      },
      { text, start: 0, end: 0 },
    );
    if (!inserted) {
      Dialog.alert(
        m(msg("Too many context items")),
        m(msg("Remove some context from the draft and try again.")),
      );
    }
    return inserted;
  }
  const next = appendQuoteToDraft(text, serializeAssistantCitation(payload.citation));
  if (!assistantCitationDraftWithinLimit(next)) {
    Dialog.alert(
      m(msg("Could not add quote")),
      m(
        msg(
          "This quote would make the message too long to send. Shorten the draft or select less text.",
        ),
      ),
    );
    return false;
  }
  setComposerDraftText(draftKey, next);
  rememberComposerDraftSelection(draftKey, next, { start: next.length, end: next.length });
  return true;
}

/** Lets this thread's replies be quoted into a new thread or another one. */
export function QuoteElsewhereProvider(props: {
  readonly enabled: boolean;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const selectDetail = useSelectWorkspaceDetail();
  const [picking, setPicking] = useState<QuotePayload | null>(null);
  const toNewThread = (payload: QuotePayload) => {
    const source = appAtomRegistry.get(
      environmentThreadShells.threadShellAtom(quoteSource(payload)),
    );
    if (!source) return;
    const draftKey = createNewTaskDraft({
      environmentId: source.environmentId,
      projectId: source.projectId,
    });
    if (source.taskGroupId) {
      setNewTaskGroupChoice(draftKey, { kind: "existing", taskGroupId: source.taskGroupId });
    }
    if (!deliverQuote(draftKey, payload, m)) return;
    selectDetail({
      name: "Thread",
      params: {
        draft: {
          environmentId: source.environmentId,
          projectId: source.projectId,
          draftId: draftKey,
        },
      },
    });
  };
  const toThread = (payload: QuotePayload, environmentId: EnvironmentId, threadId: ThreadId) => {
    setPicking(null);
    if (!deliverQuote(scopedThreadKey(environmentId, threadId), payload, m)) return;
    selectDetail({ name: "Thread", params: { environmentId, threadId } });
  };
  return (
    <QuoteElsewhereContext
      value={props.enabled ? { toNewThread, pickThread: setPicking, toThread } : null}
    >
      {props.children}
      {picking ? (
        <Sheet title={gt`Quote in thread`} onClose={() => setPicking(null)}>
          <QuoteInThreadList
            source={quoteSource(picking)}
            onSelect={(environmentId, threadId) => toThread(picking, environmentId, threadId)}
          />
        </Sheet>
      ) : null}
    </QuoteElsewhereContext>
  );
}

/** The searchable thread list a sheet shows to pick where a quote goes. */
export function QuoteInThreadList(props: {
  readonly source: ScopedThreadRef;
  readonly onSelect: (environmentId: EnvironmentId, threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const { source } = props;
  const shells = useVisibleThreadShells();
  const projects = useProjects();
  const [query, setQuery] = useState("");
  const inputRef = useRef<TextInputInstance>(null);
  // Mounts older settled threads matching the query, which shells may leave out.
  useThreadSearch([source.environmentId], query, { titlesOnly: true });
  const projectTitles = new Map(
    projects
      .filter((project) => project.environmentId === source.environmentId)
      .map((project) => [project.id, project.title]),
  );
  const projectTitle = (thread: (typeof shells)[number]) => projectTitles.get(thread.projectId);
  const threads = quoteTargetThreads(shells, source, query, projectTitle);
  const shown = threads.slice(0, PICKER_ROW_LIMIT);

  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
      contentContainerStyle={{ padding: 20, gap: 16 }}
    >
      <SearchField
        inputRef={inputRef}
        autoFocus={false}
        accessibilityLabel={gt`Search threads`}
        clearAccessibilityLabel={gt`Clear thread search`}
        placeholder={gt`Search threads or projects`}
        value={query}
        onChangeText={setQuery}
      />
      {shown.length === 0 ? (
        <Text className="py-6 text-center text-sm text-foreground-muted">
          <T>No matching threads</T>
        </Text>
      ) : (
        <ListSection
          footer={threads.length > shown.length ? gt`Search to find older threads.` : undefined}
        >
          {shown.map((thread) => (
            <ListActionRow
              key={thread.id}
              label={thread.title.trim() || gt`Untitled thread`}
              description={projectTitle(thread)}
              onPress={() => {
                void Haptics.selectionAsync();
                props.onSelect(thread.environmentId, thread.id);
              }}
            />
          ))}
        </ListSection>
      )}
    </ScrollView>
  );
}

const SEND_TO_NEW_THREAD = "new-thread";
const SEND_TO_THREAD = "thread";

/** Sends a whole reply to a new thread or a picked one, as a chip pointing at it. */
export function AssistantQuoteElsewhereButton(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly itemId: TurnItemId;
  readonly markdown: string;
  readonly iconColor: ColorValue;
  readonly buttonSize: number;
  readonly iconSize: number;
}) {
  const gt = useGT();
  const quoteElsewhere = use(QuoteElsewhereContext);
  if (!quoteElsewhere || props.markdown.trim().length === 0) return null;

  const send = (target: string) => {
    const opening = mobileAssistantMessageOpening(props.markdown);
    if (!opening) return;
    const payload: QuotePayload = {
      kind: "response",
      response: responseContextRecord(
        {
          version: 1,
          environmentId: props.environmentId,
          threadId: props.threadId,
          messageId: props.messageId,
          ...opening,
        },
        props.itemId,
      ),
    };
    void Haptics.selectionAsync();
    if (target === SEND_TO_NEW_THREAD) quoteElsewhere.toNewThread(payload);
    else if (target === SEND_TO_THREAD) quoteElsewhere.pickThread(payload);
  };

  return (
    <Menu
      accessibilityRole="button"
      accessibilityLabel={gt`Send this response to another thread`}
      actions={[
        { id: SEND_TO_NEW_THREAD, title: gt`New thread`, image: "square.and.pencil" },
        {
          id: SEND_TO_THREAD,
          title: gt({ context: "menu item that opens a thread picker" })`Thread…`,
          image: "arrow.uturn.forward",
        },
      ]}
      onPressAction={({ nativeEvent }) => send(nativeEvent.event)}
    >
      <View
        pointerEvents="none"
        className="h-7 w-7 items-center justify-center"
        style={
          Platform.OS === "android"
            ? { width: props.buttonSize, height: props.buttonSize }
            : undefined
        }
      >
        <SymbolView
          name="arrow.uturn.forward"
          size={props.iconSize}
          tintColor={props.iconColor}
          type="monochrome"
        />
      </View>
    </Menu>
  );
}

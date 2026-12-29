// The design pages an agent is writing right now. A provider that streams its file-writing calls
// reports them here piece by piece, so the design page can show a page before the file is saved.
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { DesignDraftEvent } from "@t3tools/contracts/designs";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

import { StreamedStrings } from "./streamedStrings.ts";

/** Fast enough to read as typing, slow enough that a page is redrawn a few times a second. */
const SEND_INTERVAL = "80 millis";
/** `design/<name>/<page>.html`, with one more folder for a screen of a set. */
const DESIGN_PAGE = /^design\/(?:[^/]+\/){1,2}[^/]+\.html$/i;

type DraftStart = Extract<DesignDraftEvent, { readonly _tag: "Start" }>;

interface Draft {
  readonly id: string;
  readonly path: string;
  readonly edit: DraftStart["edit"];
  text: string;
  ended: boolean;
}

/** One call that writes a file, as its input arrives. */
interface Call {
  readonly id: string;
  readonly tool: "Write" | "Edit";
  readonly cwd: string;
  readonly input: StreamedStrings;
  draft: Draft | null;
}

interface ThreadDrafts {
  readonly calls: Map<number, Call>;
  readonly drafts: Map<string, Draft>;
  /** Pages whose calls arrived whole but may not have run yet: the next call builds on them. */
  readonly written: Map<string, string>;
}

const contentsOf = ({ edit, text }: Draft) =>
  edit === null ? text : edit.before + text + edit.after;

/** Half an emoji must not travel alone: its other half is in the next piece. */
const sendable = (text: string) => (/[\uD800-\uDBFF]$/.test(text) ? text.length - 1 : text.length);

export class DesignDrafts extends Context.Service<
  DesignDrafts,
  {
    /** What a thread is writing now, as far as it got, then every change to it. */
    readonly subscribe: (threadId: ThreadId) => Stream.Stream<DesignDraftEvent>;
    /** A call that writes a file began. `index` names it until it ends. */
    readonly begin: (input: {
      readonly threadId: ThreadId;
      readonly index: number;
      readonly id: string;
      readonly tool: "Write" | "Edit";
      readonly cwd: string;
    }) => Effect.Effect<void>;
    /** More of the call's input arrived, as JSON text. */
    readonly append: (input: {
      readonly threadId: ThreadId;
      readonly index: number;
      readonly json: string;
    }) => Effect.Effect<void>;
    /** The call's input is whole; the agent saves the file next. */
    readonly end: (input: {
      readonly threadId: ThreadId;
      readonly index: number;
    }) => Effect.Effect<void>;
    /** The calls so far have run or were dropped: files on disk are what counts again. */
    readonly settle: (threadId: ThreadId) => Effect.Effect<void>;
  }
>()("t3/design/DesignDrafts") {}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const threads = new Map<ThreadId, ThreadDrafts>();
  const changes = yield* PubSub.sliding<void>(1);
  const changed = PubSub.publish(changes, undefined);

  const open = Effect.fn("DesignDrafts.open")(function* (
    thread: ThreadDrafts,
    call: Call,
    relativePath: string,
  ) {
    const start = { id: call.id, path: relativePath, text: "", ended: false };
    if (call.tool === "Write") return { ...start, edit: null } satisfies Draft;
    const replaced = call.input.whole("old_string") ?? "";
    const contents =
      thread.written.get(relativePath) ??
      (yield* fileSystem
        .readFileString(path.join(call.cwd, relativePath))
        .pipe(Effect.orElseSucceed(() => "")));
    const at = replaced === "" ? -1 : contents.indexOf(replaced);
    if (at === -1) return null;
    const edit = {
      before: contents.slice(0, at),
      replaced,
      after: contents.slice(at + replaced.length),
    };
    return { ...start, edit } satisfies Draft;
  });

  const begin: DesignDrafts["Service"]["begin"] = ({ threadId, index, id, tool, cwd }) =>
    Effect.sync(() => {
      let thread = threads.get(threadId);
      if (thread === undefined) {
        thread = { calls: new Map(), drafts: new Map(), written: new Map() };
        threads.set(threadId, thread);
      }
      thread.calls.set(index, { id, tool, cwd, input: new StreamedStrings(), draft: null });
    });

  // Untraced: it runs for every few characters the agent writes.
  const append = Effect.fnUntraced(function* ({
    threadId,
    index,
    json,
  }: Parameters<DesignDrafts["Service"]["append"]>[0]) {
    const thread = threads.get(threadId);
    const call = thread?.calls.get(index);
    if (thread === undefined || call === undefined) return;
    call.input.push(json);
    if (call.draft === null) {
      const file = call.input.whole("file_path");
      if (file === undefined) return;
      const relativePath = path
        .relative(call.cwd, path.resolve(call.cwd, file))
        .replaceAll("\\", "/");
      if (!DESIGN_PAGE.test(relativePath)) {
        thread.calls.delete(index);
        return;
      }
      if (call.tool === "Edit" && call.input.whole("old_string") === undefined) return;
      call.draft = yield* open(thread, call, relativePath);
      if (call.draft === null) {
        thread.calls.delete(index);
        return;
      }
      thread.drafts.set(call.id, call.draft);
    }
    call.draft.text = call.input.text(call.tool === "Write" ? "content" : "new_string");
    yield* changed;
  });

  const end: DesignDrafts["Service"]["end"] = ({ threadId, index }) =>
    Effect.suspend(() => {
      const thread = threads.get(threadId);
      const call = thread?.calls.get(index);
      thread?.calls.delete(index);
      if (!thread || !call?.draft) return Effect.void;
      const { draft } = call;
      draft.ended = true;
      const everywhere = draft.edit !== null && call.input.whole("replace_all") === "true";
      thread.written.set(
        draft.path,
        everywhere && draft.edit
          ? (draft.edit.before + draft.edit.replaced + draft.edit.after).replaceAll(
              draft.edit.replaced,
              () => draft.text,
            )
          : contentsOf(draft),
      );
      return changed;
    });

  const settle: DesignDrafts["Service"]["settle"] = (threadId) =>
    Effect.suspend(() => (threads.delete(threadId) ? changed : Effect.void));

  const subscribe: DesignDrafts["Service"]["subscribe"] = (threadId) =>
    Stream.unwrap(
      Effect.gen(function* () {
        /** How much of each draft this subscriber has. */
        const sent = new Map<string, number>();
        const ended = new Set<string>();
        const next = Effect.sync((): ReadonlyArray<DesignDraftEvent> => {
          const drafts = threads.get(threadId)?.drafts;
          const events: Array<DesignDraftEvent> = [];
          for (const id of [...sent.keys(), ...ended]) {
            if (drafts?.has(id)) continue;
            if (sent.delete(id)) events.push({ _tag: "End", id, written: false });
            ended.delete(id);
          }
          for (const draft of drafts?.values() ?? []) {
            const { id } = draft;
            if (ended.has(id)) continue;
            const from = sent.get(id);
            const to = sendable(draft.text);
            if (from === undefined && !draft.ended) {
              const text = draft.text.slice(0, to);
              events.push({ _tag: "Start", id, path: draft.path, edit: draft.edit, text });
            } else if (from !== undefined && to > from) {
              events.push({ _tag: "Text", id, text: draft.text.slice(from, to) });
            }
            if (!draft.ended) sent.set(id, to);
            else {
              if (sent.delete(id)) events.push({ _tag: "End", id, written: true });
              ended.add(id);
            }
          }
          return events;
        });
        // Subscribe before reading so a change during the read still reaches the stream.
        const subscription = yield* PubSub.subscribe(changes);
        return Stream.concat(
          Stream.fromEffect(
            Effect.map(next, (events): ReadonlyArray<DesignDraftEvent> => [
              { _tag: "Reset" },
              ...events,
            ]),
          ),
          Stream.fromSubscription(subscription).pipe(
            // Pieces that arrive during the wait go out together after it.
            Stream.mapEffect(() => Effect.andThen(Effect.sleep(SEND_INTERVAL), next)),
          ),
        ).pipe(Stream.flatMap(Stream.fromIterable));
      }),
    );

  return DesignDrafts.of({ subscribe, begin, append, end, settle });
});

export const layer = Layer.effect(DesignDrafts, make);

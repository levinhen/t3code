import { fileBasename } from "@t3tools/shared/path";

/** The notes file as the server has it now. */
export interface ProjectNotesFile {
  readonly contents: string;
  /** Why this device can't edit the file, or null when it can. */
  readonly locked: "too-large" | "read-only" | null;
}

/** Reads and writes one project's notes; a rejection's message is shown to the user. */
export interface ProjectNotesIo {
  readonly read: () => Promise<ProjectNotesFile>;
  readonly write: (contents: string) => Promise<void>;
}

export type ProjectNotesSaveState = "saved" | "unsaved" | "saving" | "failed" | "conflict";

export type ProjectNotesSnapshot =
  | { readonly phase: "loading" }
  | { readonly phase: "failed"; readonly error: string }
  | {
      readonly phase: "ready";
      readonly text: string;
      readonly locked: ProjectNotesFile["locked"];
      readonly save: ProjectNotesSaveState;
      /** The text differs from what the server last confirmed. */
      readonly unsaved: boolean;
      readonly error: string | null;
    };

export const PROJECT_NOTES_SAVE_DELAY_MS = 1000;

type Schedule = (run: () => void, delayMs: number) => () => void;

const scheduleTimeout: Schedule = (run, delayMs) => {
  const timer = setTimeout(run, delayMs);
  return () => clearTimeout(timer);
};

/** The folder and file name the notes path splits into, as the file RPCs take them. */
export function splitProjectNotesPath(path: string): {
  readonly cwd: string;
  readonly relativePath: string;
} {
  const relativePath = fileBasename(path);
  const folder = path.slice(0, path.length - relativePath.length).replace(/[/\\]+$/, "");
  return { cwd: folder.length === 0 ? path.slice(0, 1) : folder, relativePath };
}

/**
 * One open notes editor. Edits save on their own after a pause. Each save reads the file first and
 * stops with a conflict, instead of writing, when someone else changed it since this session last
 * read or wrote it.
 */
export function createProjectNotesSession(
  io: ProjectNotesIo,
  schedule: Schedule = scheduleTimeout,
) {
  let snapshot: ProjectNotesSnapshot = { phase: "loading" };
  const listeners = new Set<() => void>();
  let loaded = false;
  let locked: ProjectNotesFile["locked"] = null;
  // What the server held when this session last read or wrote the file.
  let base = "";
  let text = "";
  // The server's newer contents while a save is stopped on a conflict.
  let theirs: string | null = null;
  let error: string | null = null;
  let saving: Promise<void> | null = null;
  let cancelTimer: (() => void) | null = null;
  let loadId = 0;
  let disposed = false;

  const notify = (next: ProjectNotesSnapshot) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };
  const isUnsaved = () => loaded && locked === null && text !== base;
  const publish = () => {
    if (!loaded) return;
    const unsaved = isUnsaved();
    const state: ProjectNotesSaveState =
      theirs !== null
        ? "conflict"
        : saving !== null
          ? "saving"
          : !unsaved
            ? "saved"
            : error !== null
              ? "failed"
              : "unsaved";
    notify({
      phase: "ready",
      text,
      locked,
      unsaved,
      save: state,
      error: state === "failed" ? error : null,
    });
  };
  const stopTimer = () => {
    cancelTimer?.();
    cancelTimer = null;
  };
  const scheduleSave = () => {
    stopTimer();
    cancelTimer = schedule(() => {
      cancelTimer = null;
      void save();
    }, PROJECT_NOTES_SAVE_DELAY_MS);
  };

  function save(): Promise<void> {
    if (saving !== null) return saving;
    if (!isUnsaved() || theirs !== null) return Promise.resolve();
    stopTimer();
    const contents = text;
    error = null;
    const run = (async () => {
      try {
        const latest = await io.read();
        if (latest.contents !== base && latest.contents !== contents) {
          theirs = latest.contents;
          return;
        }
        if (latest.contents !== contents) await io.write(contents);
        base = contents;
      } catch (cause) {
        error = messageOf(cause);
      }
    })().finally(() => {
      saving = null;
      if (!disposed && theirs === null && error === null && isUnsaved()) scheduleSave();
      publish();
    });
    saving = run;
    publish();
    return run;
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async load() {
      const id = ++loadId;
      stopTimer();
      loaded = false;
      theirs = null;
      error = null;
      notify({ phase: "loading" });
      try {
        const file = await io.read();
        if (id !== loadId) return;
        base = file.contents;
        text = file.contents;
        locked = file.locked;
        loaded = true;
        publish();
      } catch (cause) {
        if (id !== loadId) return;
        notify({ phase: "failed", error: messageOf(cause) });
      }
    },
    edit(next: string) {
      if (!loaded || locked !== null) return;
      text = next;
      if (theirs === null) scheduleSave();
      publish();
    },
    /** Saves now, as after an error. */
    save,
    /** Saves until nothing is left; false when a save fails or stops on a conflict. */
    async flush(): Promise<boolean> {
      for (;;) {
        if (saving !== null) {
          await saving;
          continue;
        }
        if (!isUnsaved()) return true;
        if (theirs !== null) return false;
        await save();
        if (error !== null) return false;
      }
    },
    /** Resolves a conflict by writing this device's text over the server's. */
    keepMine() {
      if (theirs === null) return;
      base = theirs;
      theirs = null;
      void save();
      publish();
    },
    /** Resolves a conflict by replacing this device's text with the server's. */
    useTheirs() {
      if (theirs === null) return;
      base = theirs;
      text = theirs;
      theirs = null;
      error = null;
      stopTimer();
      publish();
    },
    /** Drops what isn't saved, so closing doesn't save it. */
    discard() {
      text = base;
      theirs = null;
      error = null;
      stopTimer();
      publish();
    },
    /** Ends the session, still saving what a pending edit left unsaved. */
    dispose() {
      disposed = true;
      loadId += 1;
      stopTimer();
      if (isUnsaved() && theirs === null) void save();
    },
  };
}

export type ProjectNotesSession = ReturnType<typeof createProjectNotesSession>;

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

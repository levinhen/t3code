import { describe, expect, it, vi } from "vite-plus/test";

import {
  createProjectNotesSession,
  PROJECT_NOTES_SAVE_DELAY_MS,
  type ProjectNotesFile,
  splitProjectNotesPath,
} from "./project-notes-session";

function setup(initial: string, locked: ProjectNotesFile["locked"] = null) {
  const server = { contents: initial };
  let pending: (() => void) | null = null;
  const delays: number[] = [];
  const io = {
    read: vi.fn(async (): Promise<ProjectNotesFile> => ({ contents: server.contents, locked })),
    write: vi.fn(async (contents: string) => {
      server.contents = contents;
    }),
  };
  const session = createProjectNotesSession(io, (run, delayMs) => {
    pending = run;
    delays.push(delayMs);
    return () => {
      if (pending === run) pending = null;
    };
  });
  const firePendingSave = () => {
    const run = pending;
    pending = null;
    run?.();
  };
  return {
    server,
    io,
    session,
    delays,
    firePendingSave,
    hasPendingSave: () => pending !== null,
    ready: () => {
      const snapshot = session.getSnapshot();
      if (snapshot.phase !== "ready") throw new Error(`notes are ${snapshot.phase}`);
      return snapshot;
    },
  };
}

describe("createProjectNotesSession", () => {
  it("saves an edit after a pause, reading the file before writing it", async () => {
    const notes = setup("");
    await notes.session.load();
    expect(notes.ready()).toMatchObject({ text: "", save: "saved", unsaved: false });

    notes.session.edit("Ship on Friday");
    expect(notes.ready()).toMatchObject({ save: "unsaved", unsaved: true });
    expect(notes.delays).toEqual([PROJECT_NOTES_SAVE_DELAY_MS]);
    expect(notes.io.write).not.toHaveBeenCalled();

    notes.firePendingSave();
    expect(notes.ready().save).toBe("saving");
    await expect(notes.session.flush()).resolves.toBe(true);

    expect(notes.io.read).toHaveBeenCalledTimes(2);
    expect(notes.server.contents).toBe("Ship on Friday");
    expect(notes.ready()).toMatchObject({ save: "saved", unsaved: false });
  });

  it("stops on a conflict instead of overwriting a change made elsewhere", async () => {
    const notes = setup("v1");
    await notes.session.load();
    notes.session.edit("mine");
    notes.server.contents = "theirs";

    await expect(notes.session.flush()).resolves.toBe(false);
    expect(notes.io.write).not.toHaveBeenCalled();
    expect(notes.ready()).toMatchObject({ save: "conflict", text: "mine", unsaved: true });

    // Typing on keeps the conflict and schedules nothing.
    notes.session.edit("mine, longer");
    expect(notes.hasPendingSave()).toBe(false);

    notes.session.keepMine();
    await expect(notes.session.flush()).resolves.toBe(true);
    expect(notes.server.contents).toBe("mine, longer");

    notes.session.edit("mine again");
    notes.server.contents = "theirs again";
    await notes.session.flush();
    notes.session.useTheirs();
    expect(notes.ready()).toMatchObject({ text: "theirs again", save: "saved", unsaved: false });
    expect(notes.server.contents).toBe("theirs again");
  });

  it("does not write when the server already has the same text", async () => {
    const notes = setup("a");
    await notes.session.load();
    notes.session.edit("b");
    notes.server.contents = "b";
    await expect(notes.session.flush()).resolves.toBe(true);
    expect(notes.io.write).not.toHaveBeenCalled();
    expect(notes.ready().save).toBe("saved");
  });

  it("saves edits made during a save after the next pause", async () => {
    const notes = setup("");
    const writeStarted = Promise.withResolvers<void>();
    const finishWrite = Promise.withResolvers<void>();
    notes.io.write.mockImplementationOnce(async (contents) => {
      writeStarted.resolve();
      await finishWrite.promise;
      notes.server.contents = contents;
    });
    await notes.session.load();
    notes.session.edit("a");
    notes.firePendingSave();
    await writeStarted.promise;

    notes.session.edit("ab");
    expect(notes.ready().save).toBe("saving");
    finishWrite.resolve();
    await notes.session.save();

    expect(notes.server.contents).toBe("a");
    expect(notes.ready().save).toBe("unsaved");
    expect(notes.hasPendingSave()).toBe(true);
    notes.firePendingSave();
    await notes.session.flush();
    expect(notes.server.contents).toBe("ab");
  });

  it("shows a failed save and retries it on the next edit", async () => {
    const notes = setup("");
    notes.io.write.mockRejectedValueOnce(new Error("Disk full"));
    await notes.session.load();
    notes.session.edit("draft");

    await expect(notes.session.flush()).resolves.toBe(false);
    expect(notes.ready()).toMatchObject({ save: "failed", error: "Disk full", unsaved: true });

    notes.session.edit("draft 2");
    expect(notes.hasPendingSave()).toBe(true);
    notes.firePendingSave();
    await expect(notes.session.flush()).resolves.toBe(true);
    expect(notes.server.contents).toBe("draft 2");
    expect(notes.ready()).toMatchObject({ save: "saved", error: null });
  });

  it("shows a failed load and loads again on retry", async () => {
    const notes = setup("hello");
    notes.io.read.mockRejectedValueOnce(new Error("Offline"));
    await notes.session.load();
    expect(notes.session.getSnapshot()).toEqual({ phase: "failed", error: "Offline" });
    await notes.session.load();
    expect(notes.ready().text).toBe("hello");
  });

  it("ignores edits to a file this device can't save", async () => {
    const notes = setup("huge", "too-large");
    await notes.session.load();
    notes.session.edit("cut");
    expect(notes.ready()).toMatchObject({ text: "huge", locked: "too-large", unsaved: false });
    expect(notes.hasPendingSave()).toBe(false);
  });

  it("saves a pending edit when it is disposed, unless it was discarded", async () => {
    const notes = setup("");
    await notes.session.load();
    notes.session.edit("last words");
    notes.session.dispose();
    expect(notes.hasPendingSave()).toBe(false);
    await notes.session.save();
    expect(notes.server.contents).toBe("last words");

    const discarded = setup("kept");
    await discarded.session.load();
    discarded.session.edit("dropped");
    discarded.session.discard();
    discarded.session.dispose();
    await discarded.session.save();
    expect(discarded.io.write).not.toHaveBeenCalled();
    expect(discarded.server.contents).toBe("kept");
  });
});

describe("splitProjectNotesPath", () => {
  it.each([
    ["/state/notes/app-1a2b3c4d/notes.md", "/state/notes/app-1a2b3c4d"],
    ["C:\\state\\notes\\app-1a2b3c4d\\notes.md", "C:\\state\\notes\\app-1a2b3c4d"],
  ])("splits %s", (path, cwd) => {
    expect(splitProjectNotesPath(path)).toEqual({ cwd, relativePath: "notes.md" });
  });
});

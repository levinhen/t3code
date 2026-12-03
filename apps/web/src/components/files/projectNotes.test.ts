import { describe, expect, it } from "vite-plus/test";

import { projectNotesHostPath, projectNotesPath } from "./projectNotes";

const config = { projectNotesRoot: "/Users/me/.t3/userdata/notes" };

describe("projectNotesPath", () => {
  it("edits a project's notes folder as its own workspace", () => {
    const notes = projectNotesPath("/Users/me/.t3/userdata/notes/my-app-0a1b2c3d/notes.md", config);
    expect(notes).toEqual({
      folder: "/Users/me/.t3/userdata/notes/my-app-0a1b2c3d",
      name: "my-app",
      relativePath: "notes.md",
    });
    expect(projectNotesHostPath(notes!, "ideas/todo.md")).toBe(
      "/Users/me/.t3/userdata/notes/my-app-0a1b2c3d/ideas/todo.md",
    );
    expect(projectNotesHostPath(notes!, "")).toBe(notes!.folder);
  });

  it("treats the notes folder itself as the folder's root", () => {
    expect(
      projectNotesPath("/Users/me/.t3/userdata/notes/my-app-0a1b2c3d", config)?.relativePath,
    ).toBe(".");
  });

  it("leaves paths outside one notes folder alone", () => {
    expect(projectNotesPath("src/index.ts", config)).toBeNull();
    expect(projectNotesPath("/Users/me/.t3/userdata/notes", config)).toBeNull();
    expect(projectNotesPath("/Users/me/.t3/userdata/notes-old/a/notes.md", config)).toBeNull();
    expect(
      projectNotesPath("/Users/me/.t3/userdata/notes/a-0a1b2c3d/../b-0a1b2c3e/notes.md", config),
    ).toBeNull();
    expect(projectNotesPath("/Users/me/.t3/userdata/notes/a/notes.md", {})).toBeNull();
  });
});

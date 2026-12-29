import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { readHtmlTweaks } from "@t3tools/shared/htmlTweaks";
import { AtomRegistry } from "effect/reactivity";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createHtmlTweakEdits, htmlTweakResets } from "./htmlTweakEdits";

const target = {
  environmentId: EnvironmentId.make("env"),
  cwd: "/repo",
  relativePath: "design.html",
};

const page = (accent: string, radius: string, body = "") =>
  `<style>:root {\n--accent: ${accent}; /* tweak: Accent */\n--radius: ${radius}; /* tweak: Radius [0..24] */\n}</style>${body}`;

function setup(contents: string) {
  const disk = { contents, writes: 0, writable: true };
  const registry = AtomRegistry.make();
  const edits = createHtmlTweakEdits({
    registry,
    debounceMs: 300,
    read: async () => disk.contents,
    write: async (_target, next) => {
      disk.writes += 1;
      if (disk.writable) disk.contents = next;
      return disk.writable;
    },
  });
  const state = () => registry.get(edits.editsAtom(target));
  const resets = () =>
    htmlTweakResets(
      state(),
      Object.fromEntries(readHtmlTweaks(disk.contents).map(({ name, value }) => [name, value])),
    );
  return { disk, edits, state, resets };
}

describe("HTML tweak edits", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("saves a drag once and keeps what an agent wrote to the file meanwhile", async () => {
    const { disk, edits, state } = setup(page("#111111", "12px"));
    edits.change(target, { "--radius": "13px" });
    edits.change(target, { "--radius": "14px" });
    disk.contents = page("#222222", "12px", "<main>New section</main>");
    await vi.advanceTimersByTimeAsync(300);

    expect(disk).toMatchObject({
      contents: page("#222222", "14px", "<main>New section</main>"),
      writes: 1,
    });
    expect(state().unsaved).toEqual({});
  });

  it("saves waiting edits at once on flush, and only once", async () => {
    const { disk, edits, state } = setup(page("#111111", "12px"));
    edits.change(target, { "--radius": "14px" });
    await edits.flush(target);
    expect(disk.contents).toBe(page("#111111", "14px"));
    expect(state().unsaved).toEqual({});
    await vi.advanceTimersByTimeAsync(300);
    expect(disk.writes).toBe(1);
  });

  it("keeps a value that could not be saved and retries it with the next edit", async () => {
    const { disk, edits, state } = setup(page("#111111", "12px"));
    disk.writable = false;
    edits.change(target, { "--radius": "14px" });
    await vi.advanceTimersByTimeAsync(300);
    expect(state().unsaved).toEqual({ "--radius": "14px" });

    disk.writable = true;
    edits.change(target, { "--accent": "#333333" });
    await vi.advanceTimersByTimeAsync(300);
    expect(disk.contents).toBe(page("#333333", "14px"));
  });

  it("resets to the values from before the user's edits, except those an agent changed since", async () => {
    const { disk, edits, resets } = setup(page("#111111", "12px"));
    for (const radius of ["14px", "16px"]) {
      edits.change(target, { "--accent": "#333333", "--radius": radius });
      await vi.advanceTimersByTimeAsync(300);
    }
    expect(resets()).toEqual({ "--accent": "#111111", "--radius": "12px" });

    disk.contents = page("#444444", "16px");
    expect(resets()).toEqual({ "--radius": "12px" });

    edits.change(target, resets());
    await vi.advanceTimersByTimeAsync(300);
    expect(disk.contents).toBe(page("#444444", "12px"));
    expect(resets()).toEqual({});
  });
});

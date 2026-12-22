import {
  type HtmlTweakValues,
  readHtmlTweaks,
  setHtmlTweakValues,
} from "@t3tools/shared/htmlTweaks";
import { Atom, type AtomRegistry } from "effect/reactivity";

import type { FileSaveTarget } from "./fileSaveSessions";

export interface HtmlTweakEdits {
  /** Values the file does not have yet. */
  readonly unsaved: HtmlTweakValues;
  /** Each saved value and the one it replaced, for Reset. */
  readonly saved: Readonly<Record<string, { readonly from: string; readonly to: string }>>;
}

export interface HtmlTweakEditsDeps {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly debounceMs: number;
  /** The file's newest contents, or null when they cannot be read. */
  readonly read: (target: FileSaveTarget) => Promise<string | null>;
  readonly write: (target: FileSaveTarget, contents: string) => Promise<boolean>;
}

/** What Reset returns each edited variable to; a value someone else has changed since is theirs. */
export function htmlTweakResets(
  { unsaved, saved }: HtmlTweakEdits,
  fileValues: HtmlTweakValues,
): HtmlTweakValues {
  const resets: Record<string, string> = {};
  for (const [name, value] of Object.entries(fileValues)) {
    const edit = saved[name];
    const original = edit?.to === value ? edit.from : value;
    if (original !== value || name in unsaved) resets[name] = original;
  }
  return resets;
}

/**
 * Edits of each file's tweaks. A save reads the file again and replaces only the edited values,
 * so it keeps what an agent wrote to the file while the user was dragging. A failed save keeps
 * its values unsaved, and the next edit retries them.
 */
export function createHtmlTweakEdits(deps: HtmlTweakEditsDeps) {
  const editsByKey = Atom.family((key: string) =>
    Atom.make<HtmlTweakEdits>({ unsaved: {}, saved: {} }).pipe(
      Atom.keepAlive,
      Atom.withLabel(`html-tweak-edits:${key}`),
    ),
  );
  const editsAtom = ({ environmentId, cwd, relativePath }: FileSaveTarget) =>
    editsByKey(`${environmentId}\u0000${cwd}\u0000${relativePath}`);
  const timers = new Map<ReturnType<typeof editsAtom>, ReturnType<typeof setTimeout>>();
  const saves = new Map<ReturnType<typeof editsAtom>, Promise<void>>();

  const save = async (target: FileSaveTarget) => {
    const atom = editsAtom(target);
    const { unsaved } = deps.registry.get(atom);
    if (Object.keys(unsaved).length === 0) return;
    const contents = await deps.read(target);
    if (contents === null) return;
    const next = setHtmlTweakValues(contents, unsaved);
    if (next !== contents && !(await deps.write(target, next))) return;
    deps.registry.update(atom, (current) => {
      const saved = { ...current.saved };
      for (const { name, value: from } of readHtmlTweaks(contents)) {
        const to = unsaved[name];
        const earlier = saved[name];
        if (to !== undefined)
          saved[name] = { from: earlier?.to === from ? earlier.from : from, to };
      }
      return {
        unsaved: Object.fromEntries(
          Object.entries(current.unsaved).filter(([name, value]) => unsaved[name] !== value),
        ),
        saved,
      };
    });
  };

  const enqueueSave = (target: FileSaveTarget) => {
    const atom = editsAtom(target);
    clearTimeout(timers.get(atom));
    timers.delete(atom);
    const saved = (saves.get(atom) ?? Promise.resolve()).then(() => save(target));
    saves.set(atom, saved);
    return saved;
  };

  return {
    editsAtom,
    /** Saves the newest edits now, for an action that replaces the file. */
    flush: enqueueSave,
    change(target: FileSaveTarget, values: HtmlTweakValues): void {
      const atom = editsAtom(target);
      deps.registry.update(atom, ({ unsaved, saved }) => ({
        unsaved: { ...unsaved, ...values },
        saved,
      }));
      clearTimeout(timers.get(atom));
      timers.set(
        atom,
        setTimeout(() => void enqueueSave(target), deps.debounceMs),
      );
    },
  };
}

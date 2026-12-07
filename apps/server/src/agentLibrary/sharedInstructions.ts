import {
  AGENT_LIBRARY_DRIVERS,
  AGENT_LIBRARY_INSTRUCTIONS_MAX_LENGTH,
  AgentLibraryError,
  type AgentLibraryDriver,
  type AgentLibraryInstructions,
  type AgentLibraryInstructionsTarget,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

export interface SharedInstructionsLayout {
  /** The shared instructions file every turned-on provider gets a copy of. */
  readonly shared: string;
  /** Each provider's own global instructions file. Cursor's is a rule file T3 Code owns. */
  readonly targets: Readonly<Record<AgentLibraryDriver, string>>;
  readonly installed: ReadonlyArray<AgentLibraryDriver>;
}

// The markers let T3 Code find and replace its copy without touching the rest of the file.
const BLOCK_START = "<!-- BEGIN T3 CODE SHARED INSTRUCTIONS";
const BLOCK_START_LINE = `${BLOCK_START} (from ~/.agents/AGENTS.md; edit them there or in T3 Code) -->`;
const BLOCK_END = "<!-- END T3 CODE SHARED INSTRUCTIONS -->";

const OWNED_FILE_DRIVERS: ReadonlySet<AgentLibraryDriver> = new Set(["cursor"]);

const fail = (subject: string) => (cause: unknown) =>
  new AgentLibraryError({ reason: "filesystem", subject, cause });

/** Without blank lines around it; a first line's indent stays. */
function bodyOf(content: string): string {
  return content.replace(/^(?:[ \t]*\r?\n)+/, "").trimEnd();
}

export function renderBlock(content: string): string {
  const body = bodyOf(content);
  return body.length === 0
    ? `${BLOCK_START_LINE}\n${BLOCK_END}`
    : `${BLOCK_START_LINE}\n${body}\n${BLOCK_END}`;
}

export function renderCursorRule(content: string): string {
  const body = bodyOf(content);
  return `---\ndescription: Shared instructions from ~/.agents/AGENTS.md, kept by T3 Code\nalwaysApply: true\n---\n${body.length === 0 ? "" : `\n${body}\n`}`;
}

/** The last complete block: a stray start marker above it is left alone. */
function findBlock(text: string): { readonly start: number; readonly end: number } | undefined {
  const endMarker = text.indexOf(BLOCK_END);
  if (endMarker === -1) return undefined;
  const start = text.lastIndexOf(BLOCK_START, endMarker);
  if (start === -1) return undefined;
  return { start, end: endMarker + BLOCK_END.length };
}

export function blockOf(text: string): string | undefined {
  const block = findBlock(text);
  return block === undefined ? undefined : text.slice(block.start, block.end);
}

export function withBlock(text: string, content: string): string {
  const rendered = renderBlock(content);
  const block = findBlock(text);
  if (block !== undefined) {
    return text.slice(0, block.start) + rendered + text.slice(block.end);
  }
  const before = text.trimEnd();
  return before.length === 0 ? `${rendered}\n` : `${before}\n\n${rendered}\n`;
}

export function withoutBlock(text: string): string {
  const block = findBlock(text);
  if (block === undefined) return text;
  const before = text.slice(0, block.start).replace(/\n+$/, "");
  const after = text.slice(block.end).replace(/^\n+/, "");
  const joined = before.length > 0 && after.length > 0 ? `${before}\n\n${after}` : before + after;
  return joined.length > 0 && !joined.endsWith("\n") ? `${joined}\n` : joined;
}

const readText = Effect.fn("AgentLibrary.readInstructionsFile")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false)))) return undefined;
  const info = yield* fs.stat(file).pipe(Effect.mapError(fail(file)));
  if (Number(info.size) > AGENT_LIBRARY_INSTRUCTIONS_MAX_LENGTH * 4) {
    return yield* new AgentLibraryError({ reason: "tooLarge", subject: file });
  }
  return yield* fs.readFileString(file).pipe(Effect.mapError(fail(file)));
});

const writeText = Effect.fn("AgentLibrary.writeInstructionsFile")(function* (
  file: string,
  text: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs
    .makeDirectory(path.dirname(file), { recursive: true })
    .pipe(Effect.mapError(fail(path.dirname(file))));
  // A plain write follows a symlinked instructions file (dotfiles) instead of replacing it.
  yield* fs.writeFileString(file, text).pipe(Effect.mapError(fail(file)));
});

const readShared = Effect.fn("AgentLibrary.readSharedInstructions")(function* (
  layout: SharedInstructionsLayout,
) {
  const content = (yield* readText(layout.shared)) ?? "";
  if (content.length > AGENT_LIBRARY_INSTRUCTIONS_MAX_LENGTH) {
    return yield* new AgentLibraryError({ reason: "tooLarge", subject: layout.shared });
  }
  return content;
});

const targetState = Effect.fn("AgentLibrary.instructionsTargetState")(function* (
  layout: SharedInstructionsLayout,
  driver: AgentLibraryDriver,
  content: string,
) {
  const text = yield* readText(layout.targets[driver]);
  if (text === undefined) return "off" as const;
  if (OWNED_FILE_DRIVERS.has(driver)) {
    return text === renderCursorRule(content) ? ("synced" as const) : ("stale" as const);
  }
  const block = blockOf(text);
  if (block === undefined) return "off" as const;
  return block === renderBlock(content) ? ("synced" as const) : ("stale" as const);
});

export const readInstructions = Effect.fn("AgentLibrary.readInstructions")(function* (
  layout: SharedInstructionsLayout,
) {
  const content = yield* readShared(layout);
  const targets = yield* Effect.forEach(
    AGENT_LIBRARY_DRIVERS,
    (driver) =>
      targetState(layout, driver, content).pipe(
        Effect.map((state): AgentLibraryInstructionsTarget => ({
          driver,
          path: layout.targets[driver],
          state,
        })),
      ),
    { concurrency: "unbounded" },
  );
  return {
    path: layout.shared,
    content,
    installed: [...layout.installed],
    targets,
  } satisfies AgentLibraryInstructions;
});

const applyTarget = Effect.fn("AgentLibrary.applyInstructionsTarget")(function* (
  layout: SharedInstructionsLayout,
  driver: AgentLibraryDriver,
  content: string | undefined,
) {
  const fs = yield* FileSystem.FileSystem;
  const file = layout.targets[driver];
  if (OWNED_FILE_DRIVERS.has(driver)) {
    if (content !== undefined) return yield* writeText(file, renderCursorRule(content));
    if (yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false))) {
      yield* fs.remove(file).pipe(Effect.mapError(fail(file)));
    }
    return;
  }
  const text = (yield* readText(file)) ?? "";
  const next = content === undefined ? withoutBlock(text) : withBlock(text, content);
  if (next !== text) yield* writeText(file, next);
});

/** Turns one provider's copy on (writing the current text) or off (removing T3 Code's part). */
export const setTarget = Effect.fn("AgentLibrary.setInstructionsTarget")(function* (
  layout: SharedInstructionsLayout,
  driver: AgentLibraryDriver,
  enabled: boolean,
) {
  if (enabled && !layout.installed.includes(driver)) {
    return yield* new AgentLibraryError({ reason: "missing", subject: layout.targets[driver] });
  }
  const content = enabled ? yield* readShared(layout) : undefined;
  yield* applyTarget(layout, driver, content);
});

/** Rewrites every turned-on provider's copy from the shared file. */
export const syncTargets = Effect.fn("AgentLibrary.syncInstructions")(function* (
  layout: SharedInstructionsLayout,
) {
  const content = yield* readShared(layout);
  for (const driver of AGENT_LIBRARY_DRIVERS) {
    if ((yield* targetState(layout, driver, content)) === "stale") {
      yield* applyTarget(layout, driver, content);
    }
  }
});

export const saveShared = Effect.fn("AgentLibrary.saveSharedInstructions")(function* (
  layout: SharedInstructionsLayout,
  content: string,
) {
  const body = bodyOf(content);
  yield* writeText(layout.shared, body.length === 0 ? "" : `${body}\n`);
  yield* syncTargets(layout);
});

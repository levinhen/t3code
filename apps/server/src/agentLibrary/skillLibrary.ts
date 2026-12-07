import {
  AGENT_LIBRARY_DRIVERS,
  AgentLibraryError,
  type AgentLibraryDriver,
  type AgentLibraryExtraSkill,
  type AgentLibrarySkill,
  type AgentLibrarySkillReach,
  type AgentLibrarySkills,
  type ServerProvider,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { parse as parseYaml } from "yaml";

/** Where each provider keeps its own skills, and where the shared library is. */
export interface SkillLibraryLayout {
  readonly library: string;
  /** Removed library skills, moved here so they can be restored by hand. */
  readonly trash: string;
  /** Each provider's own skills folders; links go in the first. */
  readonly folders: Readonly<Record<AgentLibraryDriver, ReadonlyArray<string>>>;
  /** Providers whose config folder exists on this machine. */
  readonly installed: ReadonlyArray<AgentLibraryDriver>;
}

/** Claude and Antigravity don't read `~/.agents/skills`, so library skills reach them by a link. */
export const LINKED_DRIVERS: ReadonlyArray<AgentLibraryDriver> = ["claudeAgent", "antigravity"];

const MAX_SKILL_FILE_BYTES = 1_000_000;
const FRONTMATTER = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

interface SkillMeta {
  readonly name?: string;
  readonly description?: string;
}

interface FolderEntry {
  readonly name: string;
  readonly path: string;
  /** Where a link into the library points; undefined for anything else. */
  readonly libraryTarget?: string;
  /** Neither a skill copy nor a library link: a file, or a link to nowhere. */
  readonly other: boolean;
  readonly meta?: SkillMeta;
}

const fail = (subject: string) => (cause: unknown) =>
  new AgentLibraryError({ reason: "filesystem", subject, cause });

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

export function parseSkillMeta(contents: string): SkillMeta {
  const match = FRONTMATTER.exec(contents);
  if (match === null) return {};
  let parsed: unknown;
  try {
    parsed = parseYaml(match[1]!);
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null) return {};
  const record = parsed as Record<string, unknown>;
  const name = stringField(record, "name");
  const description = stringField(record, "description");
  return {
    ...(name === undefined ? {} : { name }),
    ...(description === undefined ? {} : { description }),
  };
}

export const isInside = (path: Path.Path, parent: string, child: string) => {
  const relative = path.relative(parent, child);
  return relative.length > 0 && !relative.startsWith("..") && !path.isAbsolute(relative);
};

/** Inside a skills folder and not under one of its hidden folders, which the provider manages. */
const isManagedPath = (path: Path.Path, root: string, child: string) =>
  isInside(path, root, child) && !path.relative(root, child).startsWith(".");

/** The folder's SKILL.md frontmatter, or undefined when it holds no skill. */
const readSkill = Effect.fn("AgentLibrary.readSkill")(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(directory, "SKILL.md");
  const info = yield* fs.stat(file).pipe(Effect.orElseSucceed(() => undefined));
  if (info === undefined || info.type !== "File") return undefined;
  if (info.size > BigInt(MAX_SKILL_FILE_BYTES)) return {};
  return parseSkillMeta(yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => "")));
});

/** A skills folder's entries; hidden ones (`.system`, `.trash`) are the provider's own. */
const readFolder = Effect.fn("AgentLibrary.readFolder")(function* (
  folder: string,
  library: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const entries = yield* fs.readDirectoryEntries(folder).pipe(Effect.orElseSucceed(() => []));
  return yield* Effect.forEach(
    entries.filter((entry) => !entry.name.startsWith(".")),
    (entry) =>
      Effect.gen(function* (): Effect.fn.Return<
        FolderEntry,
        never,
        FileSystem.FileSystem | Path.Path
      > {
        const entryPath = path.join(folder, entry.name);
        if (entry.type === "SymbolicLink") {
          const link = yield* fs.readLink(entryPath).pipe(Effect.orElseSucceed(() => undefined));
          const target = link === undefined ? undefined : path.resolve(folder, link);
          if (target !== undefined && path.dirname(target) === library) {
            return { name: entry.name, path: entryPath, libraryTarget: target, other: false };
          }
        }
        const meta = yield* readSkill(entryPath);
        return meta === undefined
          ? { name: entry.name, path: entryPath, other: true }
          : { name: entry.name, path: entryPath, other: false, meta };
      }),
    { concurrency: 8 },
  );
});

const readFolders = (layout: SkillLibraryLayout) =>
  Effect.forEach(
    AGENT_LIBRARY_DRIVERS,
    (driver) =>
      Effect.forEach(layout.folders[driver], (folder) => readFolder(folder, layout.library)).pipe(
        Effect.map((folders) => [driver, folders] as const),
      ),
    { concurrency: "unbounded" },
  ).pipe(Effect.map((entries) => new Map(entries)));

/** What each provider sees, from its own folders and the library. Cursor reads Claude's and Codex's folders too. */
export const listSkills = Effect.fn("AgentLibrary.listSkills")(function* (
  layout: SkillLibraryLayout,
  providers: ReadonlyArray<ServerProvider>,
) {
  const path = yield* Path.Path;
  const libraryEntries = (yield* readFolder(layout.library, layout.library)).filter(
    (entry) => entry.meta !== undefined,
  );
  const folders = yield* readFolders(layout);
  const installed = new Set(layout.installed);

  const directories = new Set<string>(libraryEntries.map((entry) => entry.name));
  for (const driverFolders of folders.values()) {
    for (const entries of driverFolders) {
      for (const entry of entries) if (entry.meta !== undefined) directories.add(entry.name);
    }
  }

  const copyIn = (driver: AgentLibraryDriver, directory: string) =>
    folders
      .get(driver)
      ?.flat()
      .find((entry) => entry.name === directory && entry.meta !== undefined);
  const linkFolderEntry = (driver: AgentLibraryDriver, directory: string) =>
    folders.get(driver)?.[0]?.find((entry) => entry.name === directory);

  const skills = [...directories]
    .toSorted((left, right) => left.localeCompare(right))
    .map((directory): AgentLibrarySkill => {
      const library = libraryEntries.find((entry) => entry.name === directory);
      const copies = AGENT_LIBRARY_DRIVERS.flatMap((driver) =>
        (folders.get(driver) ?? [])
          .flat()
          .filter((entry) => entry.name === directory && entry.meta !== undefined)
          .map((entry) => ({ driver, path: entry.path, meta: entry.meta! })),
      );
      const meta = library?.meta ?? copies[0]?.meta ?? {};
      const fromLibrary = (driver: AgentLibraryDriver): AgentLibrarySkillReach | undefined => {
        if (library === undefined) return undefined;
        if (!LINKED_DRIVERS.includes(driver)) {
          return { driver, via: "library", path: library.path };
        }
        const entry = linkFolderEntry(driver, directory);
        if (entry?.libraryTarget === library.path) {
          return { driver, via: "library", path: library.path };
        }
        return {
          driver,
          via: "library",
          path: library.path,
          link: entry === undefined ? "missing" : "blocked",
        };
      };
      const fromFolder = (owner: AgentLibraryDriver, driver: AgentLibraryDriver = owner) => {
        const copy = copyIn(owner, directory);
        return copy === undefined ? undefined : { driver, via: "folder" as const, path: copy.path };
      };
      const reach = AGENT_LIBRARY_DRIVERS.filter((driver) => installed.has(driver)).flatMap(
        (driver): AgentLibrarySkillReach[] => {
          const found =
            driver === "cursor"
              ? (fromFolder("cursor") ??
                fromLibrary("cursor") ??
                fromFolder("codex", "cursor") ??
                fromFolder("claudeAgent", "cursor"))
              : (fromFolder(driver) ?? fromLibrary(driver));
          return found === undefined ? [] : [found];
        },
      );
      return {
        directory,
        name: meta.name ?? directory,
        ...(meta.description === undefined ? {} : { description: meta.description }),
        ...(library === undefined ? {} : { libraryPath: library.path }),
        folders: copies.map(({ driver, path: copyPath }) => ({ driver, path: copyPath })),
        reach,
      };
    });

  const managedRoots = [layout.library, ...AGENT_LIBRARY_DRIVERS.flatMap((d) => layout.folders[d])];
  const seen = new Set<string>();
  const extras: AgentLibraryExtraSkill[] = [];
  for (const provider of providers) {
    const driver = AGENT_LIBRARY_DRIVERS.find((candidate) => candidate === provider.driver);
    if (driver === undefined || !provider.enabled) continue;
    for (const skill of provider.skills) {
      if (skill.scope === "project") continue;
      if (managedRoots.some((root) => isManagedPath(path, root, skill.path))) continue;
      if (
        skills.some((row) => row.name === skill.name && row.reach.some((r) => r.driver === driver))
      )
        continue;
      const key = `${driver}\0${skill.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      extras.push({
        driver,
        name: skill.name,
        ...(skill.description === undefined ? {} : { description: skill.description }),
        path: skill.path,
      });
    }
  }

  return {
    libraryPath: layout.library,
    installed: layout.installed,
    skills,
    extras: extras.toSorted(
      (left, right) =>
        left.name.localeCompare(right.name) || left.driver.localeCompare(right.driver),
    ),
  } satisfies AgentLibrarySkills;
});

/**
 * Links every library skill into Claude's and Antigravity's folders, never over a skill already
 * there, and drops links left pointing at a removed library skill.
 */
export const linkSkills = Effect.fn("AgentLibrary.linkSkills")(function* (
  layout: SkillLibraryLayout,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const library = (yield* readFolder(layout.library, layout.library)).filter(
    (entry) => entry.meta !== undefined,
  );
  for (const driver of LINKED_DRIVERS) {
    if (!layout.installed.includes(driver)) continue;
    const folder = layout.folders[driver][0]!;
    const entries = yield* readFolder(folder, layout.library);
    for (const entry of entries) {
      if (entry.libraryTarget === undefined) continue;
      if (library.some((skill) => skill.path === entry.libraryTarget)) continue;
      yield* fs.remove(entry.path).pipe(Effect.mapError(fail(entry.path)));
    }
    const taken = new Set(entries.map((entry) => entry.name));
    const missing = library.filter((skill) => !taken.has(skill.name));
    if (missing.length === 0) continue;
    yield* fs.makeDirectory(folder, { recursive: true }).pipe(Effect.mapError(fail(folder)));
    for (const skill of missing) {
      yield* fs
        .symlink(skill.path, path.join(folder, skill.name))
        .pipe(Effect.mapError(fail(path.join(folder, skill.name))));
    }
  }
});

/** Moves a provider's own skill into the library, then links it to the providers that need a link. */
export const collectSkill = Effect.fn("AgentLibrary.collectSkill")(function* (
  layout: SkillLibraryLayout,
  driver: AgentLibraryDriver,
  directory: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let source: string | undefined;
  for (const folder of layout.folders[driver]) {
    const entry = (yield* readFolder(folder, layout.library)).find(
      (candidate) => candidate.name === directory,
    );
    if (entry?.meta !== undefined) {
      source = entry.path;
      break;
    }
  }
  if (source === undefined) {
    return yield* new AgentLibraryError({ reason: "missing", subject: directory });
  }
  const target = path.join(layout.library, directory);
  const occupied = (yield* fs
    .readDirectoryEntries(layout.library)
    .pipe(Effect.orElseSucceed(() => []))).some((entry) => entry.name === directory);
  if (occupied) {
    return yield* new AgentLibraryError({ reason: "taken", subject: directory });
  }
  yield* fs
    .makeDirectory(layout.library, { recursive: true })
    .pipe(Effect.mapError(fail(layout.library)));
  yield* fs.rename(source, target).pipe(Effect.mapError(fail(source)));
  yield* linkSkills(layout);
});

/** Moves a library skill to the trash and drops its links. */
export const removeSkill = Effect.fn("AgentLibrary.removeSkill")(function* (
  layout: SkillLibraryLayout,
  directory: string,
  now: DateTime.Utc,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const libraryPath = path.join(layout.library, directory);
  const present = (yield* fs
    .readDirectoryEntries(layout.library)
    .pipe(Effect.orElseSucceed(() => []))).some((entry) => entry.name === directory);
  if (!present) {
    return yield* new AgentLibraryError({ reason: "missing", subject: directory });
  }
  for (const driver of LINKED_DRIVERS) {
    const folder = layout.folders[driver][0]!;
    const entry = (yield* readFolder(folder, layout.library)).find(
      (candidate) => candidate.name === directory,
    );
    if (entry?.libraryTarget === libraryPath) {
      yield* fs.remove(entry.path).pipe(Effect.mapError(fail(entry.path)));
    }
  }
  yield* fs
    .makeDirectory(layout.trash, { recursive: true })
    .pipe(Effect.mapError(fail(layout.trash)));
  const stamp = DateTime.formatIso(now).replaceAll(/[:.]/g, "-");
  const trashPath = path.join(layout.trash, `${directory}-${stamp}`);
  yield* fs.rename(libraryPath, trashPath).pipe(Effect.mapError(fail(libraryPath)));
  return trashPath;
});

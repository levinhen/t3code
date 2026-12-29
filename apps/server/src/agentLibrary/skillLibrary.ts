import { AGENT_LIBRARY_DRIVERS, AgentLibraryError, type AgentLibraryDriver, type AgentLibraryExtraSkill, type AgentLibrarySkill, type AgentLibrarySkillGroup, AgentLibrarySkillGroupsFile, type AgentLibrarySkillReach, type AgentLibrarySkills } from "@t3tools/contracts/agentLibrary";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as DateTime from "effect/DateTime";
import { isSkillDisabled } from "@t3tools/shared/agentTools";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { parse as parseYaml } from "yaml";

/** Where each provider keeps its own skills, and where the shared library is. */
export interface SkillLibraryLayout {
  readonly library: string;
  /** Switched-off skills, beside the library where no provider looks. */
  readonly disabled: string;
  /** Removed library skills, moved here so they can be restored by hand. */
  readonly trash: string;
  /** The JSON file naming which skills are shown and switched together. */
  readonly groups: string;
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

const decodeGroups = Schema.decodeUnknownOption(Schema.fromJsonString(AgentLibrarySkillGroupsFile));

/**
 * The groups file, read leniently: a later group with an earlier one's name adds to it, and a skill
 * stays in the first group that names it. A missing or broken file means no groups.
 */
export const readSkillGroups = Effect.fn("AgentLibrary.readSkillGroups")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => undefined));
  if (text === undefined) return [];
  const decoded = decodeGroups(text);
  if (Option.isNone(decoded)) {
    yield* Effect.logWarning("Ignoring a skill groups file that isn't valid", { file });
    return [];
  }
  const groups = new Map<string, AgentLibrarySkillGroup>();
  const taken = new Set<string>();
  for (const group of decoded.value.groups) {
    const added: Array<AgentLibrarySkillGroup["skills"][number]> = [];
    for (const skill of group.skills) {
      if (taken.has(skill)) continue;
      taken.add(skill);
      added.push(skill);
    }
    const earlier = groups.get(group.name);
    groups.set(
      group.name,
      earlier === undefined
        ? { ...group, skills: added }
        : { ...earlier, skills: [...earlier.skills, ...added] },
    );
  }
  return [...groups.values()];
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
  const disabledEntries = (yield* readFolder(layout.disabled, layout.library)).filter(
    (entry) => entry.meta !== undefined,
  );
  const folders = yield* readFolders(layout);
  const installed = new Set(layout.installed);

  const directories = new Set<string>(
    [...libraryEntries, ...disabledEntries].map((entry) => entry.name),
  );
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
      const disabled = disabledEntries.find((entry) => entry.name === directory);
      const copies = AGENT_LIBRARY_DRIVERS.flatMap((driver) =>
        (folders.get(driver) ?? [])
          .flat()
          .filter((entry) => entry.name === directory && entry.meta !== undefined)
          .map((entry) => ({ driver, path: entry.path, meta: entry.meta! })),
      );
      const meta = library?.meta ?? disabled?.meta ?? copies[0]?.meta ?? {};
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
        ...(disabled === undefined ? {} : { disabledPath: disabled.path }),
        folders: copies.map(({ driver, path: copyPath }) => ({ driver, path: copyPath })),
        reach,
      };
    });

  const managedRoots = [
    layout.library,
    layout.disabled,
    ...AGENT_LIBRARY_DRIVERS.flatMap((d) => layout.folders[d]),
  ];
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

  const directoriesWithSkills = new Set(skills.map((skill) => skill.directory));
  const groups = (yield* readSkillGroups(layout.groups)).flatMap((group) => {
    const members = group.skills.filter((skill) => directoriesWithSkills.has(skill));
    return members.length === 0 ? [] : [{ ...group, skills: members }];
  });

  return {
    libraryPath: layout.library,
    disabledPath: layout.disabled,
    installed: layout.installed,
    skills,
    extras: extras.toSorted(
      (left, right) =>
        left.name.localeCompare(right.name) || left.driver.localeCompare(right.driver),
    ),
    groups,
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

type CopySource = "library" | "disabled" | AgentLibraryDriver;

interface SkillCopy {
  readonly source: CopySource;
  readonly path: string;
  readonly name: string;
}

/**
 * Every real copy of each skill folder, the one to keep first: the library, the switched-off
 * folder, then each provider's folders in driver order (Claude first).
 */
const readCopies = Effect.fn("AgentLibrary.readSkillCopies")(function* (
  layout: SkillLibraryLayout,
) {
  const sources: ReadonlyArray<readonly [CopySource, string]> = [
    ["library", layout.library],
    ["disabled", layout.disabled],
    ...AGENT_LIBRARY_DRIVERS.flatMap((driver) =>
      layout.folders[driver].map((folder) => [driver, folder] as const),
    ),
  ];
  const copies = new Map<string, SkillCopy[]>();
  for (const [source, folder] of sources) {
    for (const entry of yield* readFolder(folder, layout.library)) {
      if (entry.meta === undefined) continue;
      const list = copies.get(entry.name) ?? [];
      list.push({ source, path: entry.path, name: entry.meta.name ?? entry.name });
      copies.set(entry.name, list);
    }
  }
  return copies;
});

const isProviderCopy = (copy: SkillCopy) => copy.source !== "library" && copy.source !== "disabled";

/**
 * Leaves one copy of the skill, in the library when `enabled` and in the switched-off folder
 * otherwise; every other copy goes to the trash. Links are left for the caller to update.
 */
const settleSkill = Effect.fn("AgentLibrary.settleSkill")(function* (
  layout: SkillLibraryLayout,
  directory: string,
  copies: ReadonlyArray<SkillCopy>,
  keep: SkillCopy,
  enabled: boolean,
  stamp: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const trashed: string[] = [];
  for (const copy of copies) {
    if (copy === keep) continue;
    yield* fs
      .makeDirectory(layout.trash, { recursive: true })
      .pipe(Effect.mapError(fail(layout.trash)));
    const base = path.join(layout.trash, `${directory}-${copy.source}-${stamp}`);
    let trashPath = base;
    let suffix = 2;
    while (yield* fs.exists(trashPath).pipe(Effect.orElseSucceed(() => false))) {
      trashPath = `${base}-${suffix++}`;
    }
    yield* fs.rename(copy.path, trashPath).pipe(Effect.mapError(fail(copy.path)));
    trashed.push(trashPath);
  }
  const folder = enabled ? layout.library : layout.disabled;
  const target = path.join(folder, directory);
  if (keep.path !== target) {
    yield* fs.makeDirectory(folder, { recursive: true }).pipe(Effect.mapError(fail(folder)));
    yield* fs.rename(keep.path, target).pipe(Effect.mapError(fail(keep.path)));
  }
  return trashed;
});

const trashStamp = (now: DateTime.Utc) => DateTime.formatIso(now).replaceAll(/[:.]/g, "-");

/** Off when it waits in the switched-off folder or T3 Code hides it by name. */
const isOff = (copies: ReadonlyArray<SkillCopy>, hidden: ReadonlyArray<string>) =>
  copies[0]!.source === "disabled" || isSkillDisabled(hidden, copies[0]!.name);

/**
 * Gathers a skill into one folder: the library when on, the switched-off folder when off. Keeps
 * `prefer`'s copy, or else the first copy, and trashes the rest. `enabled` defaults to how its
 * switch shows now; `hidden` is T3 Code's `disabledSkills`, which the folder replaces.
 */
export interface GatherOptions {
  readonly hidden: ReadonlyArray<string>;
  readonly now: DateTime.Utc;
  readonly enabled?: boolean | undefined;
  readonly prefer?: AgentLibraryDriver | undefined;
}

export const gatherSkill = Effect.fn("AgentLibrary.gatherSkill")(function* (
  layout: SkillLibraryLayout,
  directory: string,
  options: GatherOptions,
) {
  const copies = (yield* readCopies(layout)).get(directory) ?? [];
  const keep =
    options.prefer === undefined
      ? copies[0]
      : copies.find((copy) => copy.source === options.prefer);
  if (keep === undefined) {
    return yield* new AgentLibraryError({ reason: "missing", subject: directory });
  }
  const enabled = options.enabled ?? !isOff(copies, options.hidden);
  const trashed = yield* settleSkill(
    layout,
    directory,
    copies,
    keep,
    enabled,
    trashStamp(options.now),
  );
  yield* linkSkills(layout);
  return { name: keep.name, trashed };
});

/**
 * Gathers every skill in a provider's own folder, and every one T3 Code hides by name, into the
 * library or the switched-off folder, keeping how its switch shows. Returns the names that no
 * longer need `disabledSkills`.
 */
export const collectAllSkills = Effect.fn("AgentLibrary.collectAllSkills")(function* (
  layout: SkillLibraryLayout,
  hidden: ReadonlyArray<string>,
  now: DateTime.Utc,
) {
  const stamp = trashStamp(now);
  let moved = 0;
  const trashed: string[] = [];
  const names: string[] = [];
  for (const [directory, copies] of yield* readCopies(layout)) {
    const off = isOff(copies, hidden);
    const inFolder = copies[0]!.source === (off ? "disabled" : "library");
    if (copies.length === 1 && inFolder) {
      if (isSkillDisabled(hidden, copies[0]!.name)) names.push(copies[0]!.name);
      continue;
    }
    if (copies.some(isProviderCopy)) moved++;
    trashed.push(...(yield* settleSkill(layout, directory, copies, copies[0]!, !off, stamp)));
    names.push(copies[0]!.name);
  }
  yield* linkSkills(layout);
  return { moved, trashed, names };
});

/**
 * Switches every skill the group names, as each one's own switch would: gathered into the library
 * or the switched-off folder, other copies trashed. Returns the names `disabledSkills` can drop.
 */
export const setGroupEnabled = Effect.fn("AgentLibrary.setSkillGroupEnabled")(function* (
  layout: SkillLibraryLayout,
  group: string,
  enabled: boolean,
  now: DateTime.Utc,
) {
  const members = (yield* readSkillGroups(layout.groups)).find(
    (candidate) => candidate.name === group,
  )?.skills;
  if (members === undefined) {
    return yield* new AgentLibraryError({ reason: "missing", subject: group });
  }
  const copies = yield* readCopies(layout);
  const stamp = trashStamp(now);
  const trashed: string[] = [];
  const names: string[] = [];
  for (const directory of members) {
    const found = copies.get(directory);
    if (found === undefined) continue;
    trashed.push(...(yield* settleSkill(layout, directory, found, found[0]!, enabled, stamp)));
    names.push(found[0]!.name);
  }
  yield* linkSkills(layout);
  return { trashed, names };
});

/** Moves a library or switched-off skill to the trash and drops its links. */
export const removeSkill = Effect.fn("AgentLibrary.removeSkill")(function* (
  layout: SkillLibraryLayout,
  directory: string,
  now: DateTime.Utc,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const libraryPath = path.join(layout.library, directory);
  let sourcePath: string | undefined;
  for (const folder of [layout.library, layout.disabled]) {
    const present = (yield* fs
      .readDirectoryEntries(folder)
      .pipe(Effect.orElseSucceed(() => []))).some((entry) => entry.name === directory);
    if (present) {
      sourcePath = path.join(folder, directory);
      break;
    }
  }
  if (sourcePath === undefined) {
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
  const trashPath = path.join(layout.trash, `${directory}-${trashStamp(now)}`);
  yield* fs.rename(sourcePath, trashPath).pipe(Effect.mapError(fail(sourcePath)));
  return trashPath;
});

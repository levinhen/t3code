#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- A git wrapper run by hand.
// Merges upstream into the fork and settles the conflicts that need no judgment, so whoever syncs
// reads only the rest. AGENTS.md (Syncing upstream) describes the rules and the feature list.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";

/** Files the fork rewrote and keeps whole. */
const FORK_OWNED_FILES = new Set(["AGENTS.md"]);
const FEATURES_FILE = "scripts/fork-features.tsv";
const CATALOG = /^apps\/(?:web|mobile|desktop)\/src\/i18n\/translations\/([\w-]+)\.json$/u;
// Lockfiles are regenerated, never pieced together from both sides.
const NO_UNION = /(?:^|\/)pnpm-lock\.yaml$/u;

interface Feature {
  readonly name: string;
  readonly decision: string;
  /** Files, or directories ending in `/`. */
  readonly paths: ReadonlyArray<string>;
}

// One row per feature, so `grep <path>` on the file returns only the features touching it.
const readFeatures = (): ReadonlyArray<Feature> => {
  if (!NodeFS.existsSync(FEATURES_FILE)) return [];
  return NodeFS.readFileSync(FEATURES_FILE, "utf8")
    .split("\n")
    .slice(1)
    .flatMap((row, index) => {
      if (row.trim() === "") return [];
      const [name, decision, paths, ...extra] = row.split("\t");
      if (!name || !decision || !paths || extra.length > 0) {
        throw new Error(`${FEATURES_FILE}:${index + 2}: expected feature, decision, paths.`);
      }
      return [{ name, decision, paths: paths.split(/\s+/u).filter(Boolean) }];
    });
};

const TEST = /\.(?:test|testkit)\.tsx?$/u;

// A test belongs to the rows of its source: `Foo.handoff.test.ts` to those naming `Foo.ts`.
const touches = (feature: Feature, file: string) =>
  feature.paths.some((path) =>
    path.endsWith("/")
      ? file.startsWith(path)
      : file === path || (TEST.test(file) && file.startsWith(`${path.replace(/\.tsx?$/u, "")}.`)),
  );

type Catalog = Readonly<Record<string, unknown>>;

const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

/**
 * Merges a GT catalog key by key. Keys hash the English message, so keys both sides add never
 * collide; git only sees neighbouring lines. `keepOurs` settles a key both sides changed.
 */
const mergeCatalog = (
  base: Catalog,
  ours: Catalog,
  theirs: Catalog,
  keepOurs: (key: string, value: unknown) => boolean,
) => {
  const pick = (key: string) => {
    const [b, o, t] = [base[key], ours[key], theirs[key]];
    if (same(o, t) || same(t, b)) return o;
    if (same(o, b)) return t;
    // One side dropped a key the other changed: keep it; `gt generate` drops it if unused.
    if (o === undefined) return t;
    if (t === undefined) return o;
    return keepOurs(key, o) ? o : t;
  };
  // Upstream's order, each fork-only key placed after the key it follows in ours.
  const after = new Map<string | undefined, Array<string>>();
  let anchor: string | undefined;
  for (const key of Object.keys(ours)) {
    if (Object.hasOwn(theirs, key)) anchor = key;
    else after.set(anchor, [...(after.get(anchor) ?? []), key]);
  }
  const order = [
    ...(after.get(undefined) ?? []),
    ...Object.keys(theirs).flatMap((key) => [key, ...(after.get(key) ?? [])]),
  ];
  const merged: Record<string, unknown> = {};
  for (const key of order) {
    const value = pick(key);
    if (value !== undefined) merged[key] = value;
  }
  return merged;
};

const contains = (outer: ReadonlyArray<string>, inner: ReadonlyArray<string>) =>
  `\n${outer.join("\n")}\n`.includes(`\n${inner.join("\n")}\n`);

// When one side added the other's lines and more, joining them would declare things twice.
const joinAdditions = (ours: ReadonlyArray<string>, theirs: ReadonlyArray<string>) =>
  contains(ours, theirs) ? ours : contains(theirs, ours) ? theirs : [...ours, ...theirs];

/**
 * Joins the hunks of a file merged with `merge.conflictStyle=diff3` where each side only added
 * lines, the fork's first so upstream's next addition after its own lines lands away from them.
 * Not zdiff3: it moves lines both sides added (a shared `});`) out of the hunk, so joining the
 * sides would keep one copy. Returns the 1-based lines where joined hunks start.
 */
const settleHunks = (text: string) => {
  const lines = text.split("\n");
  const out: Array<string> = [];
  const settled: Array<number> = [];
  let left = 0;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    if (!/^<{7}(?: |$)/u.test(line)) {
      out.push(line);
      continue;
    }
    const ours: Array<string> = [];
    const base: Array<string> = [];
    const theirs: Array<string> = [];
    let section = ours;
    let hasBase = false;
    let end = -1;
    for (let next = index + 1; next < lines.length; next++) {
      const current = lines[next]!;
      if (section === ours && /^\|{7}(?: |$)/u.test(current)) {
        section = base;
        hasBase = true;
      } else if (section !== theirs && /^={7}$/u.test(current)) {
        section = theirs;
      } else if (section === theirs && /^>{7}(?: |$)/u.test(current)) {
        end = next;
        break;
      } else {
        section.push(current);
      }
    }
    if (end < 0) {
      out.push(...lines.slice(index));
      left++;
      break;
    }
    if (hasBase && base.length === 0) {
      settled.push(out.length + 1);
      out.push(...joinAdditions(ours, theirs));
    } else {
      out.push(...lines.slice(index, end + 1));
      left++;
    }
    index = end;
  }
  return { text: out.join("\n"), settled, left };
};

const git = (args: ReadonlyArray<string>) =>
  NodeChildProcess.execFileSync("git", args, {
    encoding: "utf8",
    maxBuffer: 1024 * 1024 * 1024,
    stdio: ["ignore", "pipe", "inherit"],
  });

const gitSucceeds = (args: ReadonlyArray<string>) =>
  NodeChildProcess.spawnSync("git", args, { stdio: "ignore" }).status === 0;

const describeStages = (stages: ReadonlySet<number>) =>
  !stages.has(3)
    ? "upstream deleted it, the fork changed it"
    : !stages.has(2)
      ? "the fork deleted it, upstream changed it"
      : !stages.has(1)
        ? "both added it"
        : "no conflict markers (binary?)";

const sync = (target: string, fetch: boolean) => {
  NodeProcess.chdir(git(["rev-parse", "--show-toplevel"]).trim());
  if (gitSucceeds(["rev-parse", "-q", "--verify", "MERGE_HEAD"])) {
    console.error("A merge is already in progress. Finish it, or `git merge --abort` and rerun.");
    return 1;
  }
  const features = readFeatures();
  if (fetch) NodeChildProcess.execFileSync("git", ["fetch", "upstream"], { stdio: "inherit" });
  const sha = git(["rev-parse", "--short=10", target]).trim();
  const merge = NodeChildProcess.spawnSync(
    "git",
    [
      "-c",
      "merge.conflictStyle=diff3",
      "merge",
      "--no-ff",
      "--no-commit",
      "-m",
      `chore: merge ${target} (${sha})`,
      target,
    ],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  if (!gitSucceeds(["rev-parse", "-q", "--verify", "MERGE_HEAD"])) {
    if (merge.status === 0) console.log(`Already up to date with ${target} (${sha}).`);
    return merge.status ?? 1;
  }

  const stagesByPath = new Map<string, Set<number>>();
  for (const entry of git(["ls-files", "-u", "-z"]).split("\0")) {
    const match = /^\d+ [0-9a-f]+ (\d)\t(.+)$/su.exec(entry);
    if (match === null) continue;
    const stages = stagesByPath.get(match[2]!) ?? new Set<number>();
    stages.add(Number(match[1]));
    stagesByPath.set(match[2]!, stages);
  }

  const forkOwned: Array<string> = [];
  const catalogs: Array<string> = [];
  const hunkFiles: Array<string> = [];
  const settled: Array<string> = [];
  const left: Array<{ readonly path: string; readonly note: string }> = [];
  let leftHunks = 0;
  for (const [path, stages] of stagesByPath) {
    if (FORK_OWNED_FILES.has(path) && stages.has(2)) {
      git(["checkout", "--ours", "--", path]);
      forkOwned.push(path);
      continue;
    }
    const catalog = CATALOG.exec(path);
    if (catalog !== null && stages.has(2) && stages.has(3)) {
      const read = (stage: number): Catalog =>
        stages.has(stage) ? JSON.parse(git(["show", `:${stage}:${path}`])) : {};
      // The fork owns its Chinese copy; an untranslated English seed is not a translation.
      const english: Catalog =
        catalog[1] === "zh"
          ? JSON.parse(git(["show", `HEAD:${NodePath.posix.dirname(path)}/en.json`]))
          : {};
      const merged = mergeCatalog(
        read(1),
        read(2),
        read(3),
        (key, value) => catalog[1] === "zh" && !same(value, english[key]),
      );
      NodeFS.writeFileSync(path, `${JSON.stringify(merged, null, 2)}\n`);
      catalogs.push(path);
      continue;
    }
    if (stages.has(2) && stages.has(3) && !NO_UNION.test(path) && NodeFS.existsSync(path)) {
      const text = NodeFS.readFileSync(path, "utf8");
      if (/^<{7}(?: |$)/mu.test(text)) {
        const result = settleHunks(text);
        if (result.text !== text) NodeFS.writeFileSync(path, result.text);
        settled.push(...result.settled.map((line) => `  ${path}:${line}`));
        if (result.left === 0) hunkFiles.push(path);
        else {
          left.push({ path, note: `${result.left} ${result.left === 1 ? "hunk" : "hunks"}` });
          leftHunks += result.left;
        }
        continue;
      }
    }
    left.push({ path, note: NO_UNION.test(path) ? "lockfile" : describeStages(stages) });
  }
  if (catalogs.length > 0) {
    // JSON.stringify spreads every array over lines; upstream commits them formatted.
    // May fail if vite.config.ts or a package.json it imports still has conflict markers.
    try {
      NodeChildProcess.execFileSync("vp", ["fmt", ...catalogs], {
        stdio: ["ignore", "ignore", "inherit"],
      });
    } catch {
      console.warn("Note: `vp fmt` skipped (config/package.json conflicted); format catalogs later.");
    }
  }
  const resolved = [...forkOwned, ...catalogs, ...hunkFiles];
  for (let start = 0; start < resolved.length; start += 200) {
    git(["add", "--", ...resolved.slice(start, start + 200)]);
  }

  console.log(`Merging ${target} (${sha}): ${stagesByPath.size} files conflicted.`);
  console.log(
    `Settled ${resolved.length}: ${catalogs.length} translation catalogs key by key, ` +
      `${forkOwned.length} fork-owned (${forkOwned.join(", ") || "none"}), ` +
      `${hunkFiles.length} where each side only added lines.`,
  );
  if (settled.length > 0) {
    console.log(
      "\nHunks joined, fork's added lines first (`git diff HEAD...MERGE_HEAD -- <file>` shows upstream's side):",
    );
    console.log(settled.join("\n"));
  }
  const involved = new Set<Feature>();
  if (left.length > 0) {
    console.log(
      `\nLeft for you: ${left.length} files, ${leftHunks} hunks (markers include the base):`,
    );
    for (const { path, note } of left) {
      const names = features.filter((feature) => touches(feature, path));
      for (const feature of names) involved.add(feature);
      const tag =
        names.length === 0 ? "" : `  [${names.map((feature) => feature.name).join("; ")}]`;
      console.log(`  ${path} (${note})${tag}`);
    }
  }
  if (involved.size > 0) {
    console.log(`\nFork features in those files (${FEATURES_FILE}):`);
    for (const feature of involved) console.log(`  ${feature.name}: ${feature.decision}`);
  }
  const gone = features.flatMap((feature) =>
    feature.paths
      .filter((path) => !NodeFS.existsSync(path))
      .map((path) => `  ${feature.name}: ${path}`),
  );
  if (gone.length > 0) {
    console.log(`\nPaths in ${FEATURES_FILE} that no longer exist (fix the row):`);
    console.log(gone.join("\n"));
  }
  console.log(
    [
      "",
      "Next:",
      "  1. Resolve what is left, following the decision of the feature tagged on each file. When a",
      `     fork feature with no row caused a conflict, add its row to ${FEATURES_FILE}.`,
      "  2. Run `vp run i18n:generate` in apps/web, apps/mobile and apps/desktop, and translate new",
      "     keys in zh.json.",
      "  3. Check upstream's new telemetry senders stay opt-in, typecheck, and `git commit`.",
    ].join("\n"),
  );
  return 0;
};

if (import.meta.main) {
  const target = NodeProcess.argv[2];
  NodeProcess.exit(sync(target ?? "upstream/main", target === undefined));
}

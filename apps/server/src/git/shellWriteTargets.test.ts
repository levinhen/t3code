import { describe, expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

import { shellPathCandidates, shellWriteTargets } from "./shellWriteTargets.ts";

const targetsOf = (command: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    return shellWriteTargets(command, { cwd: "/repo", home: "/home/me", path }).map((target) =>
      target.scope === "file" ? target.path : `${target.scope} ${target.path}`,
    );
  }).pipe(Effect.provide(NodeServices.layer));

describe("shellWriteTargets", () => {
  it.effect.each<readonly [command: string, targets: ReadonlyArray<string>]>([
    // Reads and quoted text name files without writing them.
    ["git status --short && sed -n 1,80p src/a.ts | grep '> b.ts' 2>/dev/null", []],
    [
      "rg foo src 2>&1 | head; git stash list; git checkout -b feature/x; git restore --staged a.ts",
      [],
    ],
    ["python3 - <<'PY'\nprint(open('src/a.ts').read().replace('x', 'y'))\nPY", []],
    ["git clean -n; git clean -fdn", []],
    // Writes in the forms agents use.
    [
      "cat > src/a.ts <<'EOF'\nwriteFile('other.ts'); rm b.ts\nEOF\necho done >> log.txt",
      ["/repo/src/a.ts", "/repo/log.txt"],
    ],
    ["sed -i '' 's/a/b/' src/a.ts src/b.ts", ["/repo/src/a.ts", "/repo/src/b.ts"]],
    ["sed -i -e 's/a/b/' -e 's/c/d/' src/a.ts", ["/repo/src/a.ts"]],
    ["perl -0pi -e 's/a/b/' ~/x.ts", ["/home/me/x.ts"]],
    [
      "cd packages/x && (cd deep; rm a.ts); echo hi | tee -a b.ts",
      ["/repo/packages/x/deep/a.ts", "/repo/packages/x/b.ts"],
    ],
    [
      'F=src/a.ts; for f in $F "src/b c.ts"; do sed -i \'s/a/b/\' "$f"; done',
      ["/repo/src/a.ts", "/repo/src/b c.ts"],
    ],
    ["mv a.ts lib", ["/repo/lib", "/repo/lib/a.ts", "tree /repo/a.ts"]],
    ["rm -rf dist; oxfmt --write src/a.ts", ["tree /repo/dist", "/repo/src/a.ts"]],
    ["bash -lc 'cd sub && echo x > a.ts'", ["/repo/sub/a.ts"]],
    [
      "git -C sub checkout HEAD -- a.ts && git restore -s HEAD~1 b.ts",
      ["tree /repo/sub/a.ts", "tree /repo/b.ts"],
    ],
    ["cd sub && git stash -u", ["checkout /repo/sub"]],
    ["git reset --hard origin/main", ["checkout /repo"]],
    [
      "python3 - <<'PY'\nimport pathlib\nR=pathlib.Path('/work')\ndef sub(p):\n    (R/p).write_text('x')\nsub('src/a.ts')\nPY",
      ["/work", "/repo/src/a.ts", "/work/src/a.ts"],
    ],
    [
      "cat > /tmp/e.py <<'PY'\nopen('src/a.ts', 'w').write('x')\nPY\npython3 /tmp/e.py",
      ["/tmp/e.py", "/repo/src/a.ts"],
    ],
    // What it cannot read is left out instead of guessed.
    ["sed -i 's/a/b/' src/*.ts $(git ls-files) $UNSET/a.ts", []],
    ['cd "$(git rev-parse --show-toplevel)" && rm a.ts /abs.ts', ["/abs.ts"]],
    ["echo 'unterminated > a.ts", []],
  ])("reads %s", ([command, targets]) =>
    Effect.gen(function* () {
      expect(yield* targetsOf(command)).toEqual(targets);
    }),
  );

  it.effect("lists the texts of a command that could name a changed file", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const candidates = shellPathCandidates("cd web && ./gen.sh --out=src/a.ts '/work' b.ts", {
        cwd: "/repo",
        home: "/home/me",
        path,
      });
      expect(candidates).toEqual(
        expect.arrayContaining([
          "/repo/web/b.ts",
          "/repo/b.ts",
          "/work/b.ts",
          "/repo/web/src/a.ts",
        ]),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as SharedInstructions from "./sharedInstructions.ts";

const makeHome = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-shared-instructions-" });
  const layout: SharedInstructions.SharedInstructionsLayout = {
    shared: path.join(home, ".agents", "AGENTS.md"),
    targets: {
      claudeAgent: path.join(home, ".claude", "CLAUDE.md"),
      codex: path.join(home, ".codex", "AGENTS.md"),
      cursor: path.join(home, ".cursor", "rules", "t3code-shared.mdc"),
      antigravity: path.join(home, ".gemini", "GEMINI.md"),
    },
    installed: ["claudeAgent", "codex", "cursor"],
  };
  const states = Effect.map(SharedInstructions.readInstructions(layout), (instructions) =>
    Object.fromEntries(instructions.targets.map((target) => [target.driver, target.state])),
  );
  return { fs, path, home, layout, states };
});

describe("managed block", () => {
  it("appends after the user's text and replaces only its own part", () => {
    const first = SharedInstructions.withBlock("# Mine\n\nKeep this.\n", "Use pnpm.");
    assert.equal(first, `# Mine\n\nKeep this.\n\n${SharedInstructions.renderBlock("Use pnpm.")}\n`);
    const edited = first.replace("Keep this.", "Keep this too.") + "\nAfter.\n";
    const second = SharedInstructions.withBlock(edited, "Use vp.");
    assert.include(second, "Keep this too.");
    assert.include(second, "After.");
    assert.include(second, "Use vp.");
    assert.notInclude(second, "Use pnpm.");
    assert.equal(SharedInstructions.withoutBlock(second), "# Mine\n\nKeep this too.\n\nAfter.\n");
  });

  it("leaves a stray start marker and the text after it alone", () => {
    const stray = "<!-- BEGIN T3 CODE SHARED INSTRUCTIONS\nhand-written notes\n";
    const text = SharedInstructions.withBlock(stray, "Shared.");
    assert.include(text, "hand-written notes");
    assert.equal(SharedInstructions.blockOf(text), SharedInstructions.renderBlock("Shared."));
    assert.equal(SharedInstructions.withoutBlock(text), stray);
  });
});

it.layer(NodeServices.layer)("sharedInstructions", (it) => {
  it.effect("copies the shared file into turned-on providers and keeps them current", () =>
    Effect.gen(function* () {
      const { fs, path, layout, states } = yield* makeHome;
      yield* fs.makeDirectory(path.dirname(layout.targets.claudeAgent), { recursive: true });
      yield* fs.writeFileString(layout.targets.claudeAgent, "# My Claude notes\n");

      yield* SharedInstructions.saveShared(layout, "Answer in English.\n");
      assert.deepEqual(yield* states, {
        claudeAgent: "off",
        codex: "off",
        cursor: "off",
        antigravity: "off",
      });

      yield* SharedInstructions.setTarget(layout, "claudeAgent", true);
      yield* SharedInstructions.setTarget(layout, "cursor", true);
      const claude = yield* fs.readFileString(layout.targets.claudeAgent);
      assert.isTrue(claude.startsWith("# My Claude notes\n\n"));
      assert.include(claude, "Answer in English.");
      assert.include(yield* fs.readFileString(layout.targets.cursor), "alwaysApply: true");
      assert.equal((yield* states).claudeAgent, "synced");

      // Saving rewrites every turned-on copy; an edit made outside T3 Code shows as stale.
      yield* SharedInstructions.saveShared(layout, "Answer in Chinese.");
      assert.include(yield* fs.readFileString(layout.targets.cursor), "Answer in Chinese.");
      yield* fs.writeFileString(layout.shared, "Answer briefly.\n");
      assert.deepEqual(yield* states, {
        claudeAgent: "stale",
        codex: "off",
        cursor: "stale",
        antigravity: "off",
      });
      yield* SharedInstructions.syncTargets(layout);
      assert.equal((yield* states).claudeAgent, "synced");
      assert.include(yield* fs.readFileString(layout.targets.claudeAgent), "Answer briefly.");

      yield* SharedInstructions.setTarget(layout, "claudeAgent", false);
      yield* SharedInstructions.setTarget(layout, "cursor", false);
      assert.equal(yield* fs.readFileString(layout.targets.claudeAgent), "# My Claude notes\n");
      assert.isFalse(yield* fs.exists(layout.targets.cursor));
    }).pipe(Effect.scoped),
  );

  it.effect("writes through a symlinked instructions file and refuses missing providers", () =>
    Effect.gen(function* () {
      const { fs, path, home, layout } = yield* makeHome;
      const dotfile = path.join(home, "dotfiles", "AGENTS.md");
      yield* fs.makeDirectory(path.dirname(dotfile), { recursive: true });
      yield* fs.writeFileString(dotfile, "Mine.\n");
      yield* fs.makeDirectory(path.dirname(layout.targets.codex), { recursive: true });
      yield* fs.symlink(dotfile, layout.targets.codex);

      yield* SharedInstructions.saveShared(layout, "Shared.");
      yield* SharedInstructions.setTarget(layout, "codex", true);
      assert.equal(yield* fs.readLink(layout.targets.codex), dotfile);
      assert.include(yield* fs.readFileString(dotfile), "Shared.");

      const error = yield* Effect.flip(SharedInstructions.setTarget(layout, "antigravity", true));
      assert.equal(error.reason, "missing");
      assert.isFalse(yield* fs.exists(layout.targets.antigravity));
    }).pipe(Effect.scoped),
  );
});

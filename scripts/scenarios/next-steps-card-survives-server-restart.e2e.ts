import * as NodeSqlite from "node:sqlite";
import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

import { T3_HOME } from "../e2e.config.ts";
import { runPromise, test, WEB } from "./t3.ts";

test(
  "Next steps an agent suggested before a server restart are still offered",
  WEB,
  async ({ t3, app, screen }) => {
    const project = await t3.project("next-steps-restart");
    const thread = await t3.thread({
      project,
      title: "Fix the parser",
      messages: ["Fix the parser"],
    });
    const databasePath = await runPromise(
      Effect.map(Path.Path, (path) => path.join(T3_HOME, "userdata", "statev2.sqlite")),
    );
    using db = new NodeSqlite.DatabaseSync(databasePath);
    // What the server before this one left behind: this one never heard the agent's call.
    db.prepare(`
      INSERT INTO fork_next_step_offers (thread_id, run_id, steps, offered_at, closed_at)
      SELECT thread_id, run_id, ?, requested_at, NULL
      FROM orchestration_v2_projection_runs WHERE thread_id = ? ORDER BY ordinal DESC LIMIT 1
    `).run(
      JSON.stringify([
        { prompt: "Deploy it", newThread: false },
        { prompt: "Add a regression test", newThread: false },
      ]),
      thread.threadId,
    );

    await t3.open(thread);
    const step = screen.getByRole("button", "Send: Deploy it");
    try {
      await expect(step).toBeVisible();
    } finally {
      await app.screenshot("next-steps-card");
    }

    await screen.getByRole("button", "Dismiss suggested next steps").tap();
    const offer = db.prepare("SELECT closed_at FROM fork_next_step_offers WHERE thread_id = ?");
    await expect.poll(() => offer.get(thread.threadId)?.closed_at != null).toBe(true);
    await t3.open(thread);
    await expect(screen.getByText("fixture turn complete", { exact: false })).toBeVisible();
    await expect(step).toHaveCount(0);
  },
);

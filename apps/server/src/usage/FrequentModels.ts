import type { FrequentModels as FrequentModelsResult } from "@t3tools/contracts/frequentModels";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

const DAY_MS = 24 * 60 * 60 * 1000;
const LOOKBACK_DAYS = 90;
// A model the user moves to passes the one they left within days, not after weeks of history.
const HALF_LIFE_DAYS = 7;

export class FrequentModels extends Context.Service<
  FrequentModels,
  {
    /** The models the user and their agents started threads on, recent threads counting most. */
    readonly read: Effect.Effect<FrequentModelsResult>;
  }
>()("t3/usage/FrequentModels") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const read = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const since = DateTime.formatIso(DateTime.makeUnsafe(now - LOOKBACK_DAYS * DAY_MS));
    // Scheduled runs and a provider's own subagents use models nobody picked for the task at hand.
    const threads = yield* sql<{
      readonly instance_id: string;
      readonly model: string;
      readonly created_at: string;
    }>`
      SELECT
        json_extract(payload_json, '$.modelSelection.instanceId') AS instance_id,
        json_extract(payload_json, '$.modelSelection.model') AS model,
        created_at
      FROM orchestration_v2_projection_threads
      WHERE created_at >= ${since}
        AND (
          json_extract(payload_json, '$.createdBy') = 'user'
          OR json_extract(payload_json, '$.creationSource') = 'mcp'
        )
        AND trim(coalesce(json_extract(payload_json, '$.modelSelection.model'), '')) <> ''
    `;
    const uses = new Map<
      string,
      { instanceId: ProviderInstanceId; model: string; score: number }
    >();
    for (const thread of threads) {
      const key = `${thread.instance_id}\u0000${thread.model}`;
      const use = uses.get(key) ?? {
        instanceId: ProviderInstanceId.make(thread.instance_id),
        model: thread.model,
        score: 0,
      };
      const ageDays = (now - Date.parse(thread.created_at)) / DAY_MS;
      use.score += 2 ** (-ageDays / HALF_LIFE_DAYS);
      uses.set(key, use);
    }
    return [...uses.values()]
      .sort((left, right) => right.score - left.score)
      .map(({ instanceId, model }) => ({ instanceId, model }));
  }).pipe(
    // The `@` menu only loses its shortcuts.
    Effect.catch((cause) =>
      Effect.logWarning("failed to read the most used models", { cause }).pipe(Effect.as([])),
    ),
    Effect.withSpan("FrequentModels.read"),
  );
  return FrequentModels.of({ read });
});

export const layer = Layer.effect(FrequentModels, make);

// How full each provider's limit windows were over time, so quota use can be compared with token use
// later. Providers only report the present, and nothing here is sent anywhere.
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import { ProviderRegistry } from "../provider/ProviderRegistry.ts";

// Some providers count the reset time from now, so it drifts a little between reads.
const RESET_DRIFT_MS = 5 * 60_000;

type LimitSample = {
  readonly checked_at: string;
  readonly driver: string;
  readonly instance_id: string;
  readonly account: string | null;
  readonly window_id: string;
  readonly window_kind: string;
  readonly used_percent: number;
  readonly resets_at: string | null;
};

const samplesOf = ({
  auth,
  driver,
  instanceId,
  usageLimits,
}: ServerProvider): ReadonlyArray<LimitSample> =>
  (usageLimits?.windows ?? []).map((window) => ({
    checked_at: usageLimits!.checkedAt,
    driver,
    instance_id: instanceId,
    account: auth.email ?? auth.workspaceId ?? null,
    window_id: window.id,
    window_kind: window.kind,
    used_percent: window.usedPercent,
    resets_at: window.resetsAt ?? null,
  }));

const windowKey = (sample: LimitSample) =>
  JSON.stringify([sample.driver, sample.instance_id, sample.account, sample.window_id]);

const moved = (last: LimitSample | undefined, next: LimitSample) =>
  last === undefined ||
  last.used_percent !== next.used_percent ||
  // An unused window may restart on every read, which says nothing.
  (next.used_percent > 0 &&
    Math.abs(Date.parse(next.resets_at ?? "") - Date.parse(last.resets_at ?? "")) > RESET_DRIFT_MS);

/** Saves the windows that moved, until the snapshots end. */
export const recordLimits = Effect.fn("UsageLimitHistory.recordLimits")(function* (
  snapshots: Stream.Stream<ReadonlyArray<ServerProvider>>,
) {
  const sql = yield* SqlClient.SqlClient;
  const saved = yield* sql<LimitSample>`
    SELECT * FROM fork_usage_limit_samples WHERE id IN (
      SELECT MAX(id) FROM fork_usage_limit_samples
      GROUP BY driver, instance_id, account, window_id
    )
  `;
  const last = new Map(saved.map((sample) => [windowKey(sample), sample]));
  yield* snapshots.pipe(
    Stream.runForEach((providers) => {
      const samples: ReadonlyArray<LimitSample> = providers
        .flatMap(samplesOf)
        .filter((sample) => moved(last.get(windowKey(sample)), sample));
      if (!Arr.isReadonlyArrayNonEmpty(samples)) return Effect.void;
      return sql`INSERT INTO fork_usage_limit_samples ${sql.insert(samples)}`.pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            for (const sample of samples) last.set(windowKey(sample), sample);
          }),
        ),
        Effect.ignoreCause({ log: true }),
      );
    }),
  );
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const providers = yield* ProviderRegistry;
    yield* recordLimits(
      Stream.merge(Stream.fromEffect(providers.getProviders), providers.streamChanges),
    ).pipe(Effect.ignoreCause({ log: true }), Effect.forkScoped);
  }),
);

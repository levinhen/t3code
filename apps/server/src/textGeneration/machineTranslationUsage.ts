import * as NodeCrypto from "node:crypto";

import type { MachineTranslatorKind } from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import {
  type MachineTranslatorAccount,
  MachineTranslatorRequestError,
} from "./machineTranslators.ts";

/** Characters a month each service translates without charging: Google's $10 credit, Azure F0, DeepL API Free, Tencent Cloud TMT. */
const FREE_MONTHLY_CHARACTERS: Readonly<Record<MachineTranslatorKind, number>> = {
  google: 500_000,
  azure: 2_000_000,
  deepl: 500_000,
  tencent: 5_000_000,
};

const BILLING_TIME_ZONES: Readonly<Record<MachineTranslatorKind, string>> = {
  google: "America/Los_Angeles",
  azure: "UTC",
  deepl: "UTC",
  tencent: "Asia/Shanghai",
};

/**
 * T3 Code counts only what it sends, not other apps on the same account, so it stops short of the
 * free allowance. DeepL API Pro keys have none.
 */
export const monthlyCharacterLimit = (kind: MachineTranslatorKind, apiKey: string) =>
  kind === "deepl" && !apiKey.endsWith(":fx") ? 0 : Math.floor(FREE_MONTHLY_CHARACTERS[kind] * 0.9);

/** The month by the service's billing clock, e.g. "2026-12". */
export const billingMonth = (kind: MachineTranslatorKind, epochMillis: number) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: BILLING_TIME_ZONES[kind],
    year: "numeric",
    month: "2-digit",
  }).format(epochMillis);

// Keyed by the key, not the settings entry: removing and adding the account again keeps its count.
const accountKey = (kind: MachineTranslatorKind, account: MachineTranslatorAccount) =>
  NodeCrypto.createHash("sha256")
    .update(`${kind}\0${account.keyId ?? ""}\0${account.apiKey}`)
    .digest("hex")
    .slice(0, 16);

const UsageFile = Schema.Record(
  Schema.String,
  Schema.Struct({ month: Schema.String, characters: Schema.Number }),
);
type UsageFile = typeof UsageFile.Type;
const decodeUsageFile = Schema.decodeUnknownEffect(Schema.fromJsonString(UsageFile));

export interface MachineTranslationUsage {
  readonly used: number;
  readonly limit: number;
}

/** Characters sent per account this month, kept in a file so restarts don't reset them. */
export const makeUsageLedger = Effect.fn("MachineTranslationUsage.make")(function* (
  filePath: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const lock = yield* Semaphore.make(1);
  const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();

  const readFile = fileSystem.readFileString(filePath).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.succeed("{}"),
    ),
    Effect.flatMap(decodeUsageFile),
    Effect.mapError(
      (cause) =>
        new MachineTranslatorRequestError({
          detail: `T3 Code couldn't read how much machine translation it used this month (${filePath}), so it sends none.`,
          cause,
        }),
    ),
  );

  const usageIn = (
    file: UsageFile,
    kind: MachineTranslatorKind,
    account: MachineTranslatorAccount,
    month: string,
  ): MachineTranslationUsage => {
    const entry = file[accountKey(kind, account)];
    return {
      used: entry?.month === month ? entry.characters : 0,
      limit: monthlyCharacterLimit(kind, account.apiKey),
    };
  };

  const refuse = (
    kind: MachineTranslatorKind,
    account: MachineTranslatorAccount,
    { used, limit }: MachineTranslationUsage,
    characters: number,
  ) =>
    new MachineTranslatorRequestError({
      detail:
        limit === 0
          ? `${account.label}'s key is a paid DeepL API Pro key, which T3 Code won't use. Use a DeepL API Free key (it ends in ":fx").`
          : `${account.label} has ${Math.max(0, limit - used).toLocaleString("en-US")} of its ${limit.toLocaleString("en-US")} free characters left this month; this needs ${characters.toLocaleString("en-US")}.`,
    });

  const usage = Effect.fn("MachineTranslationUsage.usage")(function* (
    kind: MachineTranslatorKind,
    account: MachineTranslatorAccount,
  ) {
    const file = yield* readFile;
    return usageIn(file, kind, account, billingMonth(kind, yield* Clock.currentTimeMillis));
  });

  /** Fails without sending when the characters would pass the account's monthly limit. */
  const check = Effect.fn("MachineTranslationUsage.check")(function* (
    kind: MachineTranslatorKind,
    account: MachineTranslatorAccount,
    characters: number,
  ) {
    const current = yield* usage(kind, account);
    if (current.used + characters > current.limit) {
      return yield* refuse(kind, account, current, characters);
    }
  });

  /** Counts characters before they are sent, so a request that fails after reaching the service still counts. */
  const reserve = (
    kind: MachineTranslatorKind,
    account: MachineTranslatorAccount,
    characters: number,
  ) =>
    lock
      .withPermits(1)(
        Effect.gen(function* () {
          const file = yield* readFile;
          const month = billingMonth(kind, yield* Clock.currentTimeMillis);
          const current = usageIn(file, kind, account, month);
          if (current.used + characters > current.limit) {
            return yield* refuse(kind, account, current, characters);
          }
          const next: UsageFile = {
            ...file,
            [accountKey(kind, account)]: { month, characters: current.used + characters },
          };
          yield* writeFileStringAtomically({
            filePath,
            contents: `${JSON.stringify(next, null, 2)}\n`,
          }).pipe(
            Effect.mapError(
              (cause) =>
                new MachineTranslatorRequestError({
                  detail: `T3 Code couldn't record its machine translation usage (${filePath}), so it sends none.`,
                  cause,
                }),
            ),
          );
        }),
      )
      .pipe(Effect.provideContext(services));

  return { usage, check, reserve };
});

export type UsageLedger = Effect.Success<ReturnType<typeof makeUsageLedger>>;

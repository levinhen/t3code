import type { ProviderInstanceEnvironment } from "@t3tools/contracts";
import { stripAppImageRuntimeEnv } from "@t3tools/shared/appImageRuntimeEnv";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";

import { expandHomeVariable } from "./pathExpansion.ts";

export const mergeProviderInstanceEnvironment = Effect.fn(function* (
  environment: ProviderInstanceEnvironment | undefined,
  baseEnv: NodeJS.ProcessEnv = process.env,
) {
  // Commands the agent runs inherit this env; the AppImage mount's libraries would shadow the system's.
  const hostEnv = stripAppImageRuntimeEnv(baseEnv);
  if (!environment || environment.length === 0) {
    return hostEnv;
  }

  const home = yield* HostProcess.HomeDirectory;
  const windows = (yield* HostProcess.Platform) === "win32";
  const next: NodeJS.ProcessEnv = { ...hostEnv };
  for (const variable of environment) {
    // An unresolved secret reference carries no value; the registry resolves it for the provider.
    if (typeof variable.value !== "string") continue;
    // Windows reads names without regard to case, and a child gets the first spelling in sort
    // order. Upper case sorts first, so the configured value wins even where a spawn merges the
    // parent environment back in.
    const name = windows ? variable.name.toUpperCase() : variable.name;
    if (windows) {
      for (const inherited of Object.keys(next)) {
        if (inherited.toUpperCase() === name) delete next[inherited];
      }
    }
    next[name] = expandHomeVariable(name, variable.value, home);
  }
  return next;
});

/** Saved secrets supply defaults; an existing provider or host setting always wins. */
export const withAgentEnvironment = Effect.fnUntraced(function* (
  base: NodeJS.ProcessEnv,
  agentEnvironment?: Effect.Effect<NodeJS.ProcessEnv>,
) {
  if (agentEnvironment === undefined) return base;
  const defaults = yield* agentEnvironment;
  const windows = (yield* HostProcess.Platform) === "win32";
  const names = new Set(
    Object.keys(base)
      .filter((key) => base[key] !== undefined)
      .map((key) => (windows ? key.toUpperCase() : key)),
  );
  return {
    ...base,
    ...Object.fromEntries(
      Object.entries(defaults).filter(([key]) => !names.has(windows ? key.toUpperCase() : key)),
    ),
  };
});

export function sameAgentEnvironment(a: NodeJS.ProcessEnv, b: NodeJS.ProcessEnv): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

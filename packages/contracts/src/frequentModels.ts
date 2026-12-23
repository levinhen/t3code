import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

/** The models threads were started on lately, most used first. */
export const FrequentModels = Schema.Array(
  Schema.Struct({ instanceId: ProviderInstanceId, model: TrimmedNonEmptyString }),
);
export type FrequentModels = typeof FrequentModels.Type;

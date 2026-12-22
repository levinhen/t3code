import * as Schema from "effect/Schema";

import { IsoDateTime, PositiveInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

const DESIGN_FILE_PATH_MAX_LENGTH = 4_096;
const DesignFilePath = Schema.NonEmptyString.check(Schema.isMaxLength(DESIGN_FILE_PATH_MAX_LENGTH));

export const DesignVersionId = PositiveInt.pipe(Schema.brand("DesignVersionId"));
export type DesignVersionId = typeof DesignVersionId.Type;

/** What a version of an HTML design changed from the one before it. */
export const DesignVersionChange = Schema.Union([
  Schema.TaggedStruct("First", {}),
  Schema.TaggedStruct("Page", {}),
  /** Only values of the page's adjustable controls changed: their labels. */
  Schema.TaggedStruct("Controls", { labels: Schema.Array(Schema.String) }),
  /** The user chose this variant file for the page. */
  Schema.TaggedStruct("Variant", { variant: Schema.String }),
]);
export type DesignVersionChange = typeof DesignVersionChange.Type;

export const DesignVersion = Schema.Struct({
  id: DesignVersionId,
  savedAt: IsoDateTime,
  change: DesignVersionChange,
});
export type DesignVersion = typeof DesignVersion.Type;

export const DesignVersionsSyncInput = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  relativePath: DesignFilePath,
});
export type DesignVersionsSyncInput = typeof DesignVersionsSyncInput.Type;

export const DesignVersionsResult = Schema.Struct({
  /** Newest first; empty for a file that has nothing to adjust. */
  versions: Schema.Array(DesignVersion),
  /** The version the file holds now. */
  currentId: Schema.NullOr(DesignVersionId),
});
export type DesignVersionsResult = typeof DesignVersionsResult.Type;

export const DesignVersionsApplyInput = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  relativePath: DesignFilePath,
  source: Schema.Union([
    Schema.TaggedStruct("Version", { id: DesignVersionId }),
    Schema.TaggedStruct("Variant", { relativePath: DesignFilePath }),
  ]),
});
export type DesignVersionsApplyInput = typeof DesignVersionsApplyInput.Type;

export const DesignVersionsApplyResult = Schema.Struct({
  relativePath: Schema.NonEmptyString,
  contents: Schema.String,
});
export type DesignVersionsApplyResult = typeof DesignVersionsApplyResult.Type;

export class DesignVersionsError extends Schema.TaggedError<DesignVersionsError>()(
  "DesignVersionsError",
  {
    reason: Schema.Literals(["read-failed", "write-failed", "too-large", "missing", "unavailable"]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "read-failed":
        return "The design file could not be read.";
      case "write-failed":
        return "The design file could not be written.";
      case "too-large":
        return "Versions work for design files up to 1 MB.";
      case "missing":
        return "This version is no longer saved.";
      case "unavailable":
        return "Design versions are unavailable.";
    }
  }
}

import { msg } from "gt-i18n";
import type { M } from "gt-i18n";

import type { SharedLocalToolCall } from "./sharedLocalTools.ts";

export function sharedLocalToolTitle({ tool, detail }: SharedLocalToolCall, resolve: M): string {
  if (detail === undefined) {
    return resolve(
      tool === "tools"
        ? msg("Shared tool catalog")
        : tool === "query"
          ? msg("Shared query")
          : msg("Shared action"),
    );
  }
  return resolve(
    tool === "tools"
      ? msg`Shared tool catalog: ${{ detail }}`
      : tool === "query"
        ? msg`Shared query: ${{ detail }}`
        : msg`Shared action: ${{ detail }}`,
  );
}

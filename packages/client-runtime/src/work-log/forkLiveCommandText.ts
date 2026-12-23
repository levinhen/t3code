import { truncate } from "@t3tools/shared/String";
import { commandDisplayText } from "./commandLabel.ts";

const LIVE_COMMAND_MAX_LENGTH = 200;

/** The finished row's command text on one line, for the row that shows a command while it is live. */
export function liveCommandText(command: string): string {
  return truncate(commandDisplayText(command).replace(/\s+/gu, " "), LIVE_COMMAND_MAX_LENGTH);
}

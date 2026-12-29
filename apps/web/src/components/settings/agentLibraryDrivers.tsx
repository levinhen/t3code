import type { AgentLibraryDriver } from "@t3tools/contracts/agentLibrary";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";

import { cn } from "~/lib/utils";
import { providerTextColor } from "../chat/ProviderInstanceIcon";
import { AntigravityIcon, ClaudeAI, CursorIcon, type Icon, OpenAI } from "../Icons";

// Product names; never translated. Cursor is named for the folders it reads, not T3's provider.
export const DRIVER_NAMES: Readonly<Record<AgentLibraryDriver, string>> = {
  claudeAgent: "Claude",
  codex: "Codex",
  cursor: "Cursor",
  antigravity: "Antigravity",
};

const DRIVER_ICONS: Readonly<Record<AgentLibraryDriver, Icon>> = {
  claudeAgent: ClaudeAI,
  codex: OpenAI,
  cursor: CursorIcon,
  antigravity: AntigravityIcon,
};

export function DriverLogo({
  driver,
  muted = false,
}: {
  readonly driver: AgentLibraryDriver;
  readonly muted?: boolean;
}) {
  const Logo = DRIVER_ICONS[driver];
  const color = providerTextColor(ProviderDriverKind.make(driver));
  return (
    <Logo
      aria-hidden
      style={color.style}
      className={cn("size-3.5", color.className, muted && "opacity-25 grayscale")}
    />
  );
}

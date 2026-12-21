import { createFileRoute } from "@tanstack/react-router";

import { AgentLibrarySettingsPanel } from "../components/settings/AgentLibrarySettings";
import { recordBehavior } from "../state/behaviorLog";

export const Route = createFileRoute("/_chat/settings/agent-library")({
  onEnter: () => recordBehavior("skills_mcp_page.action", { data: { action: "opened" } }),
  component: AgentLibrarySettingsPanel,
});

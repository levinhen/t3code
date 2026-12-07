import { createFileRoute } from "@tanstack/react-router";

import { AgentLibrarySettingsPanel } from "../components/settings/AgentLibrarySettings";

export const Route = createFileRoute("/_chat/settings/agent-library")({
  component: AgentLibrarySettingsPanel,
});

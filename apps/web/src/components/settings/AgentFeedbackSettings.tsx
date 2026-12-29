import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { AgentFeedbackAnalysisInterval, AgentFeedbackMode } from "@t3tools/contracts/settings";
import { msg, type Msg, useGT, useMessages } from "gt-react";

import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";
import { useSettingsScope } from "./SettingsScopeContext";
import { useProjects } from "~/state/entities";

const AGENT_FEEDBACK_MODES = AgentFeedbackMode.literals;
const AGENT_FEEDBACK_MODE_LABELS: Record<AgentFeedbackMode, string | Msg> = {
  off: msg`Off`,
  "on-request": msg`When I ask`,
  auto: msg`Automatic`,
};
const AGENT_FEEDBACK_MODE_DESCRIPTIONS: Record<AgentFeedbackMode, string | Msg> = {
  off: msg`Agents save no feedback.`,
  "on-request": msg`When you ask, agents show you a short report about T3 Code and save it on this machine if you approve. Nothing is sent anywhere.`,
  auto: msg`Agents also save reports about T3 Code problems they hit on their own, such as a T3 tool that failed. Nothing is sent anywhere.`,
};
const AGENT_FEEDBACK_ANALYSIS_INTERVAL_LABELS: Record<AgentFeedbackAnalysisInterval, string | Msg> =
  {
    daily: msg`Daily`,
    weekly: msg`Weekly`,
  };
const NO_ANALYSIS_PROJECT = "none";

/** Shows only when every machine in scope honors it; older servers drop the setting. */
export function AgentFeedbackRow() {
  const searchableSetting = useSearchableSetting();
  const { scope, connectedEnvironments, targets } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  const m = useMessages();
  // Each machine keeps its own analysis project, so only the mode is compared across machines.
  const firstMode = targets[0]?.settings.agentFeedback.mode;
  const mixed = targets.some((target) => target.settings.agentFeedback.mode !== firstMode);
  if (
    scope.kind === "project" ||
    scope.kind === "checkout" ||
    connectedEnvironments.length === 0 ||
    connectedEnvironments.some(
      (environment) => environment.serverConfig?.environment.capabilities.agentFeedback !== true,
    )
  )
    return null;
  const [onlyEnvironment] = connectedEnvironments;
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("agent-feedback")}
      settingKeys={["agentFeedback"]}
      description={
        mixed
          ? gt`The selected machines use different agent feedback modes.`
          : m(AGENT_FEEDBACK_MODE_DESCRIPTIONS[settings.agentFeedback.mode])
      }
      control={
        <Select
          value={mixed ? null : settings.agentFeedback.mode}
          onValueChange={(mode) => {
            if (mode !== null) updateSettings({ agentFeedback: { mode } });
          }}
        >
          <SelectTrigger size="sm" className="w-full sm:w-40" aria-label={gt`Agent feedback`}>
            <SelectValue>
              {(mode: AgentFeedbackMode | null) =>
                mode === null ? gt`Mixed` : m(AGENT_FEEDBACK_MODE_LABELS[mode])
              }
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {AGENT_FEEDBACK_MODES.map((mode) => (
              <SelectItem key={mode} hideIndicator value={mode}>
                {m(AGENT_FEEDBACK_MODE_LABELS[mode])}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    >
      {/* Projects belong to one machine, so the analysis is chosen per machine. */}
      {!mixed &&
      settings.agentFeedback.mode !== "off" &&
      connectedEnvironments.length === 1 &&
      onlyEnvironment !== undefined ? (
        <div className="mt-2 mb-2 border-l-2 border-border/60 ps-3">
          <AgentFeedbackAnalysisRows environmentId={onlyEnvironment.environmentId} />
        </div>
      ) : null}
    </SettingsRow>
  );
}

function AgentFeedbackAnalysisRows(props: { readonly environmentId: EnvironmentId }) {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  const m = useMessages();
  const projects = useProjects().filter(
    (project) => project.environmentId === props.environmentId && project.isScratch !== true,
  );
  const { analysisProjectId, analysisInterval } = settings.agentFeedback;
  const chosen = projects.find((project) => project.id === analysisProjectId);
  return (
    <>
      <SettingsRow
        title={gt`Run the analysis in`}
        className="px-0 py-2 sm:px-0"
        description={gt`Reports from every project are analyzed. When there are new ones, an agent in this project reads them against T3 Code's source and replies in a new thread, so pick the project that holds T3 Code's source. Checking for reports starts no agent.`}
        control={
          <Select
            value={analysisProjectId ?? NO_ANALYSIS_PROJECT}
            onValueChange={(value) => {
              if (value === null) return;
              updateSettings({
                agentFeedback: {
                  analysisProjectId: value === NO_ANALYSIS_PROJECT ? null : (value as ProjectId),
                },
              });
            }}
          >
            <SelectTrigger
              size="sm"
              className="w-full sm:w-40"
              aria-label={gt`Project that analyzes agent feedback`}
            >
              <SelectValue>
                {(value: string | null) =>
                  value === null || value === NO_ANALYSIS_PROJECT
                    ? gt`Don't analyze`
                    : (chosen?.title ?? gt`Removed project`)
                }
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              <SelectItem hideIndicator value={NO_ANALYSIS_PROJECT}>
                {gt`Don't analyze`}
              </SelectItem>
              {projects.map((project) => (
                <SelectItem key={project.id} hideIndicator value={project.id}>
                  {project.title}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      {analysisProjectId !== null ? (
        <SettingsRow
          title={gt`How often to analyze`}
          className="px-0 py-2 sm:px-0"
          description={gt`Starts at most one analysis per interval, and only when there are new reports. The first starts within an hour.`}
          control={
            <Select
              value={analysisInterval}
              onValueChange={(interval) => {
                if (interval !== null)
                  updateSettings({ agentFeedback: { analysisInterval: interval } });
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-full sm:w-40"
                aria-label={gt`How often agent feedback is analyzed`}
              >
                <SelectValue>
                  {(interval: AgentFeedbackAnalysisInterval | null) =>
                    interval === null ? null : m(AGENT_FEEDBACK_ANALYSIS_INTERVAL_LABELS[interval])
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {AgentFeedbackAnalysisInterval.literals.map((interval) => (
                  <SelectItem key={interval} hideIndicator value={interval}>
                    {m(AGENT_FEEDBACK_ANALYSIS_INTERVAL_LABELS[interval])}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
      ) : null}
    </>
  );
}

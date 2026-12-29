import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { AuthFilesystemWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import type { AppBarAction } from "../../components/ui/AppBar.types";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { useEnvironmentServerConfig, useServerConfigs } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentsWithScope } from "../../state/session";
import { SettingsSection } from "../settings/components/SettingsSection";

// Servers without project notes don't say where they keep them.
const hasProjectNotes = (config: ServerConfig | null | undefined) =>
  config?.projectNotesRoot !== undefined;

export function useCanOpenProjectNotes(environmentId: EnvironmentId | null): boolean {
  const supported = hasProjectNotes(useEnvironmentServerConfig(environmentId));
  const permitted = useAtomValue(projectEnvironment.ensureNotes.permissionAtom(environmentId));
  return supported && permitted;
}

function useOpenProjectNotes() {
  const navigation = useNavigation();
  return (project: EnvironmentProject) =>
    navigation.navigate("ProjectNotes", {
      environmentId: project.environmentId,
      projectId: project.id,
    });
}

/** The thread bar's way to its project's notes, or null where the server has none. */
export function useProjectNotesAction(project: EnvironmentProject | null): AppBarAction | null {
  const gt = useGT();
  const open = useOpenProjectNotes();
  const available = useCanOpenProjectNotes(project?.environmentId ?? null);
  if (project === null || !available) return null;
  return {
    accessibilityLabel: gt`Project notes`,
    icon: "doc.text",
    overflowOnly: true,
    separateBackground: false,
    onPress: () => open(project),
  };
}

/** Opens the notes of each checkout of a project, on the machines that keep notes. */
export function ProjectNotesSection(props: {
  readonly members: readonly EnvironmentProject[];
  readonly environments: readonly {
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }[];
}) {
  const gt = useGT();
  const open = useOpenProjectNotes();
  const configs = useServerConfigs();
  const writable = useEnvironmentsWithScope(props.members, AuthFilesystemWriteScope);
  const members = props.members.filter(
    (member) =>
      writable.has(member.environmentId) && hasProjectNotes(configs.get(member.environmentId)),
  );
  if (members.length === 0) return null;
  return (
    <SettingsSection
      title={gt({ context: "noun, settings section for a project's notes" })`Notes`}
      footer={gt`Notes are kept by T3 Code on the project's machine, not in its repository.`}
    >
      {members.map((member, index) => {
        const environment = props.environments.find(
          (entry) => entry.environmentId === member.environmentId,
        );
        return (
          <View
            key={`${member.environmentId}:${member.id}`}
            className={index === 0 ? undefined : "border-t border-border-subtle"}
          >
            <ListActionRow
              icon="doc.text"
              label={
                props.members.length > 1 && environment !== undefined
                  ? gt`Open notes on ${{ environment: environment.label }}`
                  : gt`Open notes`
              }
              onPress={() => open(member)}
            />
          </View>
        );
      })}
    </SettingsSection>
  );
}

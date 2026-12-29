import { RegistryContext } from "@effect/atom-react";
import { type StaticScreenProps, useNavigation, usePreventRemove } from "@react-navigation/native";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import { useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { ControlPill } from "../../components/ui/ControlPill";
import * as Dialog from "../../components/ui/Dialog";
import { KeyboardSheetBody } from "../../components/ui/KeyboardSheetBody";
import { Notice } from "../../components/ui/Notice";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useProject } from "../../state/entities";
import { createProjectNotesIo } from "./project-notes-io";
import {
  createProjectNotesSession,
  type ProjectNotesSession,
  type ProjectNotesSnapshot,
} from "./project-notes-session";

export type ProjectNotesParams = {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
};

/** A project's notes.md, which lives on its server outside the repository. */
export function ProjectNotesScreen({ route }: StaticScreenProps<ProjectNotesParams>) {
  const gt = useGT();
  const navigation = useNavigation();
  const registry = useContext(RegistryContext);
  const project = useProject(route.params);
  const [session] = useState(() =>
    createProjectNotesSession(createProjectNotesIo(registry, route.params)),
  );
  const notes = useSyncExternalStore(session.subscribe, session.getSnapshot);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the notes from the server when the sheet opens, and saves a pending edit when it goes away
  useEffect(() => {
    void session.load();
    return session.dispose;
  }, [session]);

  const closing = useRef(false);
  usePreventRemove(notes.phase === "ready" && notes.unsaved, ({ data }) => {
    if (closing.current) return;
    closing.current = true;
    void session.flush().then((saved) => {
      closing.current = false;
      if (saved) {
        navigation.dispatch(data.action);
        return;
      }
      Dialog.confirm({
        title: gt`Discard unsaved notes?`,
        message: gt`Your latest changes aren't saved.`,
        cancelText: gt`Keep editing`,
        confirmText: gt`Discard changes`,
        destructive: true,
        onConfirm: () => {
          session.discard();
          navigation.dispatch(data.action);
        },
      });
    });
  });

  return (
    <View className="flex-1 bg-sheet">
      <SheetHeader
        title={gt({ context: "noun, title of a project's notes" })`Notes`}
        subtitle={project?.title}
        onClose={() => navigation.goBack()}
      />
      <KeyboardSheetBody
        toolbar={
          notes.phase === "ready" ? <NotesStatus notes={notes} session={session} /> : undefined
        }
      >
        {notes.phase === "loading" ? (
          <View className="flex-1 items-center justify-center">
            <AppActivityIndicator accessibilityLabel={gt`Loading notes`} />
          </View>
        ) : notes.phase === "failed" ? (
          <View className="gap-3">
            <Notice tone="danger" icon="exclamationmark.triangle" message={notes.error} />
            <View className="flex-row">
              <Button label={gt`Try again`} onPress={() => void session.load()} />
            </View>
          </View>
        ) : (
          <View className="min-h-0 flex-1 gap-3">
            {notes.save === "conflict" ? (
              <View className="gap-3">
                <Notice
                  icon="exclamationmark.triangle"
                  iconTone="danger"
                  message={gt`These notes changed somewhere else while you were editing, so your changes aren't saved.`}
                />
                <View className="flex-row gap-2">
                  <Button label={gt`Discard mine`} onPress={session.useTheirs} />
                  <Button
                    label={gt`Save mine instead`}
                    tone="contrast"
                    onPress={session.keepMine}
                  />
                </View>
              </View>
            ) : null}
            {notes.error !== null ? (
              <Notice tone="danger" icon="exclamationmark.triangle" message={notes.error} />
            ) : null}
            {notes.locked !== null ? (
              <Notice
                icon={{ ios: "lock", android: "lock" }}
                message={
                  notes.locked === "too-large"
                    ? gt`These notes are too large to edit on this device.`
                    : gt`These notes can't be edited from this device.`
                }
              />
            ) : null}
            <TextInput
              multiline
              scrollEnabled
              textAlignVertical="top"
              accessibilityLabel={gt`Project notes`}
              placeholder={gt`Write anything about this project…`}
              editable={notes.locked === null}
              value={notes.text}
              onChangeText={session.edit}
              className="min-h-0 flex-1 rounded-[20px] border-0 bg-grouped-card p-4 text-base text-foreground"
            />
          </View>
        )}
      </KeyboardSheetBody>
    </View>
  );
}

function NotesStatus(props: {
  readonly notes: Extract<ProjectNotesSnapshot, { readonly phase: "ready" }>;
  readonly session: ProjectNotesSession;
}) {
  const gt = useGT();
  const { notes } = props;
  const failed = notes.save === "failed" || notes.save === "conflict";
  const label =
    notes.locked !== null
      ? gt`Read only`
      : notes.save === "saving"
        ? gt`Saving…`
        : notes.save === "unsaved"
          ? gt`Unsaved changes`
          : notes.save === "failed"
            ? gt`Couldn't save`
            : notes.save === "conflict"
              ? gt`Not saved`
              : gt`Saved`;
  return (
    <>
      <View
        accessible
        accessibilityLiveRegion="polite"
        className="min-h-11 flex-1 flex-row items-center gap-2"
      >
        {notes.save === "saving" ? (
          <AppActivityIndicator size="small" />
        ) : notes.save === "saved" && notes.locked === null ? (
          <SymbolView name="checkmark.circle" size={16} tintColorClassName="accent-icon-muted" />
        ) : failed ? (
          <SymbolView
            name="exclamationmark.triangle"
            size={16}
            tintColorClassName="accent-danger-foreground"
          />
        ) : null}
        <Text
          className={failed ? "text-sm text-danger-foreground" : "text-sm text-foreground-muted"}
        >
          {label}
        </Text>
      </View>
      {notes.save === "failed" ? (
        <ControlPill
          variant="pill"
          icon="arrow.clockwise"
          label={gt`Retry`}
          onPress={() => void props.session.save()}
        />
      ) : null}
    </>
  );
}

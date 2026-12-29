import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentId, TaskGroupId } from "@t3tools/contracts/baseSchemas";
import { ROOM_NOTICE_MAX_BYTES, roomNoticeBytes } from "@t3tools/contracts/room";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { AsyncResult } from "effect/reactivity";
import { useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";

import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { roomEnvironment, useRoom, useRoomTaskGroup } from "../../state/rooms";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { PullRequestSheetContent } from "../pull-requests/PullRequestSheetContent";
import type { RoomParams } from "./room-navigation";

/** Edits the room's notice, which every thread in the task group gets on its next turn. */
export function RoomNoticeSheet({ route }: StaticScreenProps<RoomParams>) {
  const environmentId = EnvironmentId.make(String(route.params.environmentId));
  const roomId = TaskGroupId.make(String(route.params.taskGroupId));
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const result = useRoom(environmentId, roomId);
  const group = useRoomTaskGroup(environmentId, roomId);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const setNotice = useAtomCommand(roomEnvironment.setNotice, { reportFailure: false });
  const notice = AsyncResult.isSuccess(result) ? result.value.notice : null;
  const open = AsyncResult.isSuccess(result) && result.value.state.status === "open";
  // The text being edited, and the notice's revision when the edit started.
  const [draft, setDraft] = useState<{ readonly text: string; readonly revision: number } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const value = draft?.text ?? notice?.text ?? "";
  const allowed = canOperate && open && notice !== null;
  const unchanged = draft === null || draft.text.trim() === notice?.text;
  const changedMeanwhile = draft !== null && notice !== null && draft.revision !== notice.revision;
  const bytes = roomNoticeBytes(value);
  const tooLong = bytes > ROOM_NOTICE_MAX_BYTES;

  const save = async () => {
    if (!allowed || unchanged || tooLong || inFlight.current || draft === null || notice === null) {
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setError(null);
    // A change saved meanwhile is named below the field, so saving replaces it knowingly.
    const saved = await setNotice({
      environmentId,
      input: { roomId, text: draft.text, expectedRevision: notice.revision },
    });
    inFlight.current = false;
    setBusy(false);
    if (saved._tag === "Failure") {
      if (!isAtomCommandInterrupted(saved)) {
        setError(
          errorDisplayMessage(squashAtomCommandFailure(saved), m) ??
            gt`The notice was not saved. Try again.`,
        );
      }
      return;
    }
    navigation.goBack();
  };

  return (
    <PullRequestSheetContent
      busy={busy}
      title={gt`Notice`}
      subtitle={group?.title ?? gt`Notice board`}
      footer={
        <Button
          fullWidth
          tone="contrast"
          label={busy ? gt`Saving…` : gt`Save`}
          loading={busy}
          disabled={!allowed || unchanged || tooLong}
          onPress={() => void save()}
        />
      }
    >
      <TextInput
        multiline
        autoFocus
        editable={!busy && allowed}
        accessibilityLabel={gt`Notice`}
        placeholder={gt`Compact shared index: who does what, branches, key files, shared-folder notes.`}
        placeholderTextColorClassName="accent-foreground-muted"
        value={value}
        onChangeText={(text) =>
          setDraft((current) => ({ text, revision: current?.revision ?? notice?.revision ?? 0 }))
        }
        className="min-h-48 rounded-[20px] bg-grouped-card p-4 text-base text-foreground"
        style={{ textAlignVertical: "top" }}
      />
      <Text
        className={
          tooLong
            ? "text-xs text-danger-foreground"
            : changedMeanwhile
              ? "text-xs text-warning-foreground"
              : "text-xs text-foreground-muted"
        }
      >
        {tooLong
          ? gt`Too long for every thread to get whole. Move details into notes in the shared folder and link them here.`
          : changedMeanwhile
            ? gt`Someone changed the notice while you edited it. Saving replaces their version.`
            : gt`Threads in the task group get the notice on their next turn. Saving wakes no one.`}
      </Text>
      <Text
        className={
          tooLong
            ? "text-xs tabular-nums text-danger-foreground"
            : "text-xs tabular-nums text-foreground-muted"
        }
      >
        {gt`${{ used: bytes }} / ${{ max: ROOM_NOTICE_MAX_BYTES }} bytes`}
      </Text>
      {error === null ? null : (
        <Text selectable className="text-sm text-danger-foreground">
          {error}
        </Text>
      )}
    </PullRequestSheetContent>
  );
}

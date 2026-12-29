import {
  composerAudience,
  matchesMentionQuery,
  mentionQueryAt,
  roomSpeakerLabel,
} from "@t3tools/client-runtime/state/room-presentation";
import type { RoomState } from "@t3tools/contracts/room";
import { T, useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";

import { ComposerActionButton } from "../../components/ComposerToolbar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { Menu } from "../../components/ui/Menu";
import {
  askInDraft,
  completeMentionInDraft,
  draftRecipients,
  type RoomSpeaker,
  unaskInDraft,
} from "./room-logic";
import { RoomAvatar, RoomSpeakerLine } from "./RoomSpeakerParts";

export interface RoomComposerReply {
  readonly seq: number;
  readonly author: string;
  /** The member a reply asks, whatever the text starts with. */
  readonly mention: string | null;
}

const MAX_SUGGESTIONS = 6;
const EVERYONE_ACTION = "everyone";

/**
 * Writes to the room. A message wakes the members whose `@handle`s it starts with; the To menu
 * puts them there or takes them off, and typing `@` suggests members.
 */
export function RoomComposer(props: {
  readonly speakers: ReadonlyArray<RoomSpeaker>;
  readonly state: RoomState;
  readonly disabled: boolean;
  readonly draft: string;
  readonly onDraftChange: (draft: string) => void;
  readonly reply: RoomComposerReply | null;
  readonly onCancelReply: () => void;
  readonly onContinue: () => void;
  readonly onStop: (() => Promise<void>) | null;
  readonly onSend: (text: string) => Promise<boolean>;
  readonly bottomInset: number;
  readonly onHeightChange: (height: number) => void;
}) {
  const { draft, speakers } = props;
  const gt = useGT();
  const m = useMessages();
  const [selection, setSelection] = useState<{ start: number; end: number } | null>(null);
  // Set only right after an insertion, so the native input keeps its own caret otherwise.
  const [placed, setPlaced] = useState<{ start: number; end: number } | null>(null);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);

  const replyHandle =
    props.reply?.mention != null &&
    speakers.some((speaker) => speaker.handle === props.reply?.mention)
      ? props.reply.mention
      : null;
  const recipients = draftRecipients(draft, speakers, replyHandle);
  const query =
    selection === null || selection.start !== selection.end
      ? null
      : mentionQueryAt(draft, selection.start);
  const suggestions =
    query === null
      ? []
      : speakers
          .filter((speaker) => matchesMentionQuery(speaker, query.query))
          .slice(0, MAX_SUGGESTIONS);
  const pickSuggestion = (speaker: RoomSpeaker) => {
    if (selection === null) return;
    const next = completeMentionInDraft(draft, selection.start, speaker.handle);
    if (next === null) return;
    props.onDraftChange(next.text);
    setSelection({ start: next.caret, end: next.caret });
    setPlaced({ start: next.caret, end: next.caret });
  };
  const send = async () => {
    const text = draft.trim();
    if (text.length === 0 || sendingRef.current || props.disabled) return;
    sendingRef.current = true;
    setSending(true);
    const sent = await props.onSend(text);
    sendingRef.current = false;
    setSending(false);
    if (sent) props.onDraftChange("");
  };

  const [stopping, setStopping] = useState(false);
  const stop = async () => {
    if (props.onStop === null || stopping) return;
    setStopping(true);
    await props.onStop();
    setStopping(false);
  };
  const paused = props.state.status === "open" && props.state.pausedAt !== null;
  return (
    <View
      className="absolute inset-x-3 bottom-0 gap-2"
      style={{ paddingBottom: props.bottomInset }}
      onLayout={(event) => props.onHeightChange(event.nativeEvent.layout.height)}
    >
      {paused ? (
        <View className="flex-row items-center gap-2 rounded-2xl border border-warning-border bg-card px-3 py-2">
          <Text className="min-w-0 flex-1 text-xs text-warning-foreground">
            {props.state.pauseReason === "budget"
              ? gt`Members used this round's wakes. Continue, or send a message to start a new round.`
              : gt`The discussion is paused. Continue, or send a message to start a new round.`}
          </Text>
          {props.disabled ? null : (
            <Button
              size="compact"
              tone="secondary"
              label={gt`Continue`}
              onPress={props.onContinue}
            />
          )}
        </View>
      ) : null}
      {suggestions.length > 0 ? (
        <GlassSurface
          glassEffectStyle="clear"
          tintColorClassName="accent-glass-surface"
          style={{ borderRadius: 16, overflow: "hidden" }}
        >
          <ScrollView
            className="max-h-[200px]"
            keyboardShouldPersistTaps="always"
            showsVerticalScrollIndicator={false}
            accessibilityLabel={gt`Members`}
          >
            {suggestions.map((speaker, index) => (
              <Pressable
                key={speaker.threadId}
                accessibilityRole="button"
                accessibilityLabel={gt`Mention ${{ name: roomSpeakerLabel(speaker) }}`}
                onPress={() => pickSuggestion(speaker)}
                className="flex-row items-center gap-2.5 border-border px-3.5 py-2.5 active:opacity-60"
                style={{
                  borderBottomWidth:
                    index === suggestions.length - 1 ? 0 : StyleSheet.hairlineWidth,
                }}
              >
                <RoomAvatar speaker={speaker} size={22} />
                <RoomSpeakerLine speaker={speaker} className="flex-1 text-sm" />
                <Text className="shrink-0 text-xs text-foreground-muted">{`@${speaker.handle}`}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </GlassSurface>
      ) : null}
      <GlassSurface chrome="none" className="gap-0.5 p-1">
        {props.reply === null ? null : (
          <View className="flex-row items-center gap-2 px-3 pt-1.5">
            <Text numberOfLines={1} className="min-w-0 flex-1 text-xs text-foreground-muted">
              {gt`Replying to #${{ seq: props.reply.seq }} from ${{ author: props.reply.author }}`}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Cancel reply`}
              hitSlop={10}
              onPress={props.onCancelReply}
              className="active:opacity-60"
            >
              <SymbolView name="xmark" size={12} tintColorClassName="accent-icon-muted" />
            </Pressable>
          </View>
        )}
        <View className="flex-row items-center gap-2 px-3 pt-1.5">
          <Menu
            accessible
            accessibilityRole="button"
            accessibilityLabel={gt`Choose whom this message wakes`}
            title={gt`Wakes`}
            actions={[
              {
                id: EVERYONE_ACTION,
                title: gt`Everyone`,
                state: recipients.length === 0 ? "on" : "off",
              },
              ...speakers.map((speaker) => ({
                id: speaker.handle,
                title: speaker.name,
                subtitle:
                  speaker.title === null
                    ? `@${speaker.handle}`
                    : `${speaker.title} · @${speaker.handle}`,
                state: recipients.includes(speaker) ? ("on" as const) : ("off" as const),
                ...(speaker.handle === replyHandle ? { attributes: { disabled: true } } : {}),
              })),
            ]}
            onPressAction={({ nativeEvent }) => {
              const handle = nativeEvent.event;
              if (handle === EVERYONE_ACTION) {
                props.onDraftChange(unaskInDraft(draft, null));
                return;
              }
              const asked = recipients.some((speaker) => speaker.handle === handle);
              props.onDraftChange(asked ? unaskInDraft(draft, handle) : askInDraft(draft, handle));
            }}
          >
            <View className="flex-row items-center gap-1">
              <Text className="text-xs text-foreground-muted">
                <T context="the room members a message asks">To:</T>
              </Text>
              <Text
                numberOfLines={1}
                className="max-w-[220px] text-xs font-t3-medium text-foreground"
              >
                {recipients.length === 0
                  ? gt`everyone`
                  : recipients.map((speaker) => speaker.name).join(", ")}
              </Text>
              <SymbolView name="chevron.down" size={10} tintColorClassName="accent-icon-muted" />
            </View>
          </Menu>
          {recipients.length === 0 ? (
            <Text numberOfLines={1} className="ml-auto shrink text-xs text-foreground-muted">
              {composerAudience(speakers.length, m)}
            </Text>
          ) : null}
        </View>
        <View className="flex-row items-end gap-1">
          <TextInput
            accessibilityLabel={gt`Message the members`}
            multiline
            maxLength={20_000}
            editable={!props.disabled && !sending}
            placeholder={
              props.disabled
                ? gt`This notice board is read-only.`
                : gt`Message the members. Type @ to ask one of them.`
            }
            placeholderTextColorClassName="accent-foreground-muted"
            value={draft}
            onChangeText={props.onDraftChange}
            selection={placed ?? undefined}
            onSelectionChange={(event) => {
              setSelection(event.nativeEvent.selection);
              setPlaced(null);
            }}
            onBlur={() => setSelection(null)}
            className="max-h-36 min-h-12 min-w-0 flex-1 rounded-[24px] border-0 bg-transparent px-3 py-3 text-base text-foreground"
          />
          {props.onStop === null ? null : (
            <ComposerActionButton
              accessibilityLabel={gt`Stop discussion`}
              icon="stop.fill"
              variant="danger"
              disabled={stopping}
              onPress={() => void stop()}
            />
          )}
          <View>
            <Button
              label={sending ? gt`Sending…` : gt({ context: "verb, button" })`Send`}
              tone="contrast"
              disabled={props.disabled || sending || draft.trim().length === 0}
              onPress={() => void send()}
            />
          </View>
        </View>
      </GlassSurface>
    </View>
  );
}

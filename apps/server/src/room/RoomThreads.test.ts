import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ChatAttachment, ChatAttachmentId } from "@t3tools/contracts/chatAttachment";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import { resolveAttachmentPath } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import { copyRoomAttachments } from "./RoomThreads.ts";

const layer = ServerConfig.layerTest(process.cwd(), { prefix: "t3-room-attachments-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
);

it.effect("each member gets its own copy of the room's files, the same on a resend", () =>
  Effect.gen(function* () {
    const { attachmentsDir } = yield* ServerConfig.ServerConfig;
    const fileSystem = yield* FileSystem.FileSystem;
    const room: ChatAttachment = {
      type: "file",
      id: ChatAttachmentId.make("room-669c6872-00000000-0000-4000-8000-000000000001"),
      name: "notes.txt",
      mimeType: "text/plain",
      sizeBytes: 5,
    };
    const lost: ChatAttachment = {
      ...room,
      id: ChatAttachmentId.make("room-x-00000000-0000-4000-8000-00000000dead"),
    };
    const roomPath = resolveAttachmentPath({ attachmentsDir, attachment: room })!;
    yield* fileSystem.makeDirectory(attachmentsDir, { recursive: true });
    yield* fileSystem.writeFileString(roomPath, "notes");
    yield* fileSystem.writeFileString(`${roomPath}.txt`, "notes as text");

    const send = (threadId: string) =>
      copyRoomAttachments({
        threadId: ThreadId.make(threadId),
        messageId: MessageId.make("message:room:delivery-1"),
        attachments: [room, lost],
      });
    const [ada] = yield* send("thread-ada");
    const [bo] = yield* send("thread-bo");
    expect(ada!.id).not.toBe(room.id);
    expect(ada!.id).not.toBe(bo!.id);
    const adaPath = resolveAttachmentPath({ attachmentsDir, attachment: ada! })!;
    expect(yield* fileSystem.readFileString(adaPath)).toBe("notes");
    expect(yield* fileSystem.readFileString(`${adaPath}.txt`)).toBe("notes as text");
    // A resend reuses the copy; a file the room lost is left out.
    expect(yield* send("thread-ada")).toEqual([ada]);

    // Deleting one member's copy leaves the room's and the other member's.
    yield* fileSystem.remove(adaPath);
    expect(yield* fileSystem.exists(roomPath)).toBe(true);
    expect(
      yield* fileSystem.exists(resolveAttachmentPath({ attachmentsDir, attachment: bo! })!),
    ).toBe(true);
  }).pipe(Effect.provide(layer)),
);

import type { ChatAttachment, EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { FileIcon, XIcon } from "lucide-react";

import { useAssetUrlState } from "~/assets/assetUrls";
import type { AttachmentUploadState } from "~/lib/attachmentUploadState";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";

/** A room message's files: images as thumbnails that open full size, other files by name. */
export function RoomMessageAttachments(props: {
  readonly environmentId: EnvironmentId;
  readonly attachments: ReadonlyArray<ChatAttachment>;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {props.attachments.map((attachment) => (
        <RoomMessageAttachment
          key={attachment.id}
          environmentId={props.environmentId}
          attachment={attachment}
        />
      ))}
    </div>
  );
}

function RoomMessageAttachment(props: {
  readonly environmentId: EnvironmentId;
  readonly attachment: ChatAttachment;
}) {
  const { attachment } = props;
  const image = attachment.type === "image";
  const state = useAssetUrlState(props.environmentId, {
    _tag: "attachment",
    attachmentId: attachment.id,
    fileName: attachment.name,
    mimeType: attachment.mimeType,
    disposition: image ? "inline" : "attachment",
  });
  const url = state._tag === "Success" ? state.url : null;
  if (image) {
    return (
      <a href={url ?? undefined} target="_blank" rel="noreferrer" aria-label={attachment.name}>
        {url === null ? (
          <span className="flex size-24 items-center justify-center rounded-lg border bg-muted">
            <Spinner size="sm" />
          </span>
        ) : (
          <img
            src={url}
            alt={attachment.name}
            className="max-h-48 max-w-64 rounded-lg border object-contain"
          />
        )}
      </a>
    );
  }
  return (
    <a
      href={url ?? undefined}
      className="inline-flex max-w-64 items-center gap-1.5 rounded-md border bg-card px-2 py-1 text-xs hover:bg-accent/40"
    >
      <FileIcon aria-hidden className="size-3.5 shrink-0" />
      <span className="truncate">{attachment.name}</span>
    </a>
  );
}

export interface RoomDraftFile {
  readonly id: string;
  readonly name: string;
  /** For images, a local preview until the message is sent. */
  readonly previewUrl: string | null;
}

/** Files waiting in the composer, with their upload state and a way to take each back out. */
export function RoomDraftFiles(props: {
  readonly files: ReadonlyArray<RoomDraftFile>;
  readonly uploads: Readonly<Record<string, AttachmentUploadState>>;
  readonly onRemove: (id: string) => void;
}) {
  const gt = useGT();
  return (
    <div className="flex flex-wrap gap-2" data-testid="room-draft-files">
      {props.files.map((file) => {
        const upload = props.uploads[file.id];
        return (
          <span
            key={file.id}
            className="inline-flex max-w-56 items-center gap-1.5 rounded-md border bg-card py-0.5 ps-1 pe-0.5 text-xs"
          >
            {file.previewUrl === null ? (
              <FileIcon aria-hidden className="size-3.5 shrink-0" />
            ) : (
              <img src={file.previewUrl} alt="" className="size-6 shrink-0 rounded object-cover" />
            )}
            <span className="min-w-0 truncate">{file.name}</span>
            {upload?.status === "uploading" ? <Spinner size="sm" /> : null}
            {upload?.status === "failed" ? (
              <span className="shrink-0 text-destructive">{gt("Upload failed")}</span>
            ) : null}
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt("Remove {name}", { name: file.name })}
              onClick={() => props.onRemove(file.id)}
            >
              <XIcon aria-hidden />
            </Button>
          </span>
        );
      })}
    </div>
  );
}

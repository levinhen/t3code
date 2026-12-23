import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T } from "gt-react";
import { PencilRulerIcon } from "lucide-react";

import { useDesignBoard, useShowDesignConversation, useThreadDesign } from "~/state/designs";
import { buildThreadRouteParams } from "~/threadRoutes";

import { Button } from "../ui/button";

/** Leads from a design's conversation back to its design page, which a board's screens share. */
export function DesignPageButton(props: { readonly threadRef: ScopedThreadRef }) {
  const { threadRef } = props;
  const design = useThreadDesign(threadRef);
  const board = useDesignBoard(threadRef);
  const pageRef =
    board === null ? threadRef : scopeThreadRef(threadRef.environmentId, board.threadId);
  const showConversation = useShowDesignConversation(pageRef);
  const navigate = useNavigate();
  if (design === null && board === null) return null;
  return (
    <Button
      size="xs"
      variant="outline"
      className="shrink-0 [-webkit-app-region:no-drag]"
      onClick={() => {
        showConversation(false);
        if (pageRef.threadId !== threadRef.threadId) {
          void navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(pageRef),
          });
        }
      }}
    >
      <PencilRulerIcon />
      <T context="button: opens the step-by-step design page of this thread">Design page</T>
    </Button>
  );
}

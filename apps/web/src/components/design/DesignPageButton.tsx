import type { ScopedThreadRef } from "@t3tools/contracts";
import { T } from "gt-react";
import { PencilRulerIcon } from "lucide-react";

import { useShowDesignConversation, useThreadDesign } from "~/state/designs";

import { Button } from "../ui/button";

/** Leads from a design thread's conversation back to its design page. */
export function DesignPageButton(props: { readonly threadRef: ScopedThreadRef }) {
  const design = useThreadDesign(props.threadRef);
  const showConversation = useShowDesignConversation(props.threadRef);
  if (design === null) return null;
  return (
    <Button
      size="xs"
      variant="outline"
      className="shrink-0 [-webkit-app-region:no-drag]"
      onClick={() => showConversation(false)}
    >
      <PencilRulerIcon />
      <T context="button: opens the step-by-step design page of this thread">Design page</T>
    </Button>
  );
}

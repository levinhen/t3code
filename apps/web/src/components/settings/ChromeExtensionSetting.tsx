import { AuthAccessWriteScope, AuthPreviewOperateScope } from "@t3tools/contracts/auth";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { setPairingTokenOnUrl } from "@t3tools/shared/remote";
import { msg, T, useGT } from "gt-react";
import { useState } from "react";

import { resolvePrimaryEnvironmentHttpUrl } from "~/environments/primary/target";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { authEnvironment } from "~/state/auth";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

/** Pairs the T3 Chrome extension, which runs Chrome-profile tabs in the user's own Chrome. */
export function ChromeExtensionSetting() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const environmentId = usePrimaryEnvironmentId();
  const canCreate = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const createPairingCredential = useAtomCommand(authEnvironment.createPairingCredential, {
    reportFailure: false,
  });
  const [creating, setCreating] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard<void>({
    target: {
      target: "Chrome connection link",
      unavailableMessage: msg("Clipboard API is unavailable while copying the connection link."),
      failureMessage: msg("Failed to copy the connection link to the clipboard."),
    },
  });

  const create = async () => {
    if (environmentId === null || creating) return;
    setCreating(true);
    const result = await createPairingCredential({
      environmentId,
      input: { label: gt`Chrome extension`, scopes: [AuthPreviewOperateScope] },
    });
    setCreating(false);
    if (result._tag === "Success") {
      const url = setPairingTokenOnUrl(
        new URL(resolvePrimaryEnvironmentHttpUrl("/pair")),
        result.value.credential,
      ).toString();
      setLink(url);
      copyToClipboard(url, undefined);
    } else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not create a connection link`,
          description: error instanceof Error ? error.message : undefined,
        }),
      );
    }
  };

  return (
    <SettingsRow
      {...searchableSetting("browser-chrome")}
      description={gt`Tabs on the Chrome profile open in your own Chrome, with your logins, in a window per task group. In Chrome, load the unpacked extension from ~/.t3/chrome-extension, then paste a connection link into its popup. Each link works once; revoke the extension under Sharing & access.`}
      control={
        <Button
          size="sm"
          variant="outline"
          disabled={environmentId === null || !canCreate || creating}
          onClick={() => void create()}
        >
          {isCopied ? <T>Copied</T> : <T>Copy connection link</T>}
        </Button>
      }
    >
      {link ? (
        <code className="mt-2 block break-all rounded-md bg-muted px-2 py-1.5 font-mono text-xs text-muted-foreground select-all">
          {link}
        </code>
      ) : null}
    </SettingsRow>
  );
}

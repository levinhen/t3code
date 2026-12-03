# Secrets

Save API keys, tokens, and passwords for your agents once so they can find them when needed, or keep credentials in 1Password and store only references in T3 Code.

> Note: Secret providers (such as 1Password) are in preview and may not appear in every build. Saved secrets and in-thread secret request cards work everywhere.

## Saved secrets

Open **Settings → Secrets** and select **Add secret**. Only the value is required. Add tags that say
what it is for, such as `cloudflare` and `api-token`; tags you used before are suggested. You can
also give it a key, the name agents see. Without one, T3 Code makes one from the tags, such as
`CLOUDFLARE_API_TOKEN`.

Agents search your saved secrets by tag and key (`search_secrets`). A match reaches the agent as a private file its
commands can read for about 24 hours. T3 Code does not put the value in the conversation.

For credentials that commands normally read from the environment (such as `GITHUB_TOKEN`), enable
**Inject at agent startup** when adding or editing a saved secret. It is off by default, including
for previously saved secrets. Use a valid environment variable name as the key. Set an explicit key if your scripts rely on its
name, rather than letting T3 Code derive one from the tags. T3 Code adds the
value under that key when starting an agent process, without replacing an existing provider or host
environment variable. The agent's own shell and sandbox policies still apply. The opt-in applies to
agents on this environment, including scheduled tasks and delegated agents, so use it only for
credentials you want those agents and their subprocesses to have. Do not enable it for a one-time
code or a credential that should only be used for a particular task.

Edits, disabling injection, and deletion apply to new processes; already running processes keep
their original environment until stopped. T3 Code cannot inject into an externally managed OpenCode
server; agents there can still search for saved secrets on demand. If the vault is locked, new agents
can start without injected secrets.

Saved secrets belong to the environment you are connected to. The desktop app seals them with a key
kept in your computer's keychain. A server without the desktop app keeps them in a file only your
user can read, and the Secrets page says which.

## Connect 1Password

Install and sign in to the [1Password CLI](https://developer.1password.com/docs/cli/) (`op`) on the **T3 Code server machine**. On headless or remote servers, use a [1Password service account](./secrets-1password-service-account.md) or [1Password Connect](./secrets-1password-connect.md) so `op` doesn't wait for desktop approval.

1. Open **Settings → Secrets → Add provider** (configured per environment).
2. Enter a name and the 1Password account shorthand, sign-in address (without `https://`), or ID from `op account list`.

## Use secret references

Credential fields in Settings (provider env vars, source control tokens, usage keys, device host tokens) include a source picker: choose **Value** for a literal value or select your 1Password provider and paste a reference like `op://vault/item/field`.

- Click the check button to verify a reference immediately.
- T3 Code reads secrets on demand (e.g. when starting a provider). If 1Password is locked, unlock it on the server and click **Refresh** in **Settings → Providers**.
- Removing a secret provider clears fields referencing it in T3 Code without touching 1Password.

## When an agent needs a secret you have not saved

If nothing saved matches when an agent calls `search_secrets`, T3 Code displays a private card in the thread (web, desktop, and mobile) instead of asking you to paste into chat. On web and desktop it opens as a dialog; select **Add secret** on the card to open it again.

- Enter the value (or pick a 1Password reference if configured and permitted), check the tags, and select **Give to agent** (or **Decline**).
- Leave **Keep for later searches** on to save it, or turn it off for a one-time code such as a PIN or a pairing code. Saving secrets (in Settings or from the card) requires permission to manage providers; a session without it can still give a secret to the agent once.
- Values never appear in conversation history. For T3 tools, the secret is passed directly without exposing it to the agent; for shell commands, the value is written to a private temporary file readable by the agent's commands for ~24 hours.

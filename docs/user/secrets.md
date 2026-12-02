# Secrets

Save API keys, tokens and passwords for your agents once, and they find them when they need them.
T3 Code can also read credentials from a secret provider, so the credential stays in your password
manager and T3 Code saves only a reference to it.

Secret providers are in preview and are not in every build yet. Saved secrets work everywhere.

## Saved secrets

Open **Settings → Secrets** and select **Add secret**. Only the value is required. Add tags that say
what it is for, such as `cloudflare` and `api-token`; tags you used before are suggested. You can
also give it a key, the name agents see. Without one, T3 Code makes one from the tags, such as
`CLOUDFLARE_API_TOKEN`.

Agents search your saved secrets by tag and key. A match reaches the agent as a private file its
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

## Secret providers

1Password is the supported provider. T3 Code reads secrets with the
[1Password CLI](https://developer.1password.com/docs/cli/) (`op`), so `op` must be installed and
signed in on the machine that runs the T3 Code server. When you use T3 Code on another machine or
from your phone, that is the remote machine, not the device in front of you.

A desktop sign-in asks for approval on that machine, which a remote user cannot answer. On a remote
or headless server, sign `op` in with a [service account](./secrets-1password-service-account.md) or a
[Connect server](./secrets-1password-connect.md) instead.

To add one, open **Settings → Secrets**, select **Add provider**, and enter a name and the
1Password account: the shorthand, sign-in address (without `https://`), or ID that
`op account list` shows. Secret providers belong to the environment you are connected to. Each
environment keeps its own list.

## Use a secret reference

Credential fields in Settings, such as provider environment variables and credentials, source
control tokens, usage limit keys, and device host tokens, show a source picker next to the field.
Pick **Value** to save the credential itself, or pick a secret provider and enter a reference such
as `op://vault/item/field`. Copy the reference from 1Password with **Copy Secret Reference**.
Select the check button next to a reference to read it now. If it reads, providers that use it
start using the new value.

T3 Code reads the secret when it needs it, for example when a provider starts. Change the
credential in 1Password and refresh to use the new value.

## When a secret cannot be read

If 1Password is locked or signed out, the provider or feature that needs the secret shows an error
naming the secret provider. Unlock 1Password on the server's machine, then select **Refresh** in
**Settings → Providers**. T3 Code never replaces a saved credential it cannot read with another
login.

## Remove a secret provider

When you remove a secret provider in **Settings → Secrets**, T3 Code lists the fields that read
from it. Removing it clears those fields, so set them again before you need them. The secrets in
1Password are not touched.

## When an agent needs a secret you have not saved

If nothing saved matches, the agent's search opens a card. On web and desktop it opens as a dialog;
select **Add secret** on the card to open it again. Enter the value, check the tags, and select
**Give to agent**. Leave **Keep for later searches** on to save it, or turn it off for a one-time
code such as a PIN or a pairing code. Select **Decline** if you would rather not give it. You can
answer from web, desktop, or mobile.

Saving secrets, in Settings or from the card, needs permission to manage providers. A session
without it can still give a secret to the agent once.

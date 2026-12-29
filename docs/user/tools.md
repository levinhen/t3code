# MCP servers and skills

T3 Code can add MCP servers to the agent sessions on an environment and hide skills from its
agents. Add servers in **Settings → Skills & MCP → MCP servers**, where a secret value you type goes
to T3 Code's secret store. You can also ask an agent to add a server: it asks you for any key
in a private card, and T3 Code keeps the key in its secret store, never in settings.json. You can also edit
the environment's `<t3-home>/userdata/settings.json` (`~/.t3/userdata/settings.json` by default)
yourself. T3 Code reads the file as soon as it's saved. Agent sessions get the change when they
next start.

The mobile app lists each server once for all your environments. Tap one to sign in, change it, or add
it to more environments. A server's saved secrets stay on the environment that has them, so adding it
to another one asks for them again.

If the file isn't valid JSON or holds a value T3 Code can't read, T3 Code runs on default settings
until the file is fixed. The server log says what it couldn't read.

## MCP servers

Servers go under `mcpServers`, keyed by name. A name starts with a lowercase letter and uses only
lowercase letters, digits, `-` and `_`, up to 48 characters. Otherwise the JSON from a server's docs
works as written. Never put a key or token in this file. Name an environment variable instead, as
`${NAME}`, `${NAME:-default}` or `${env:NAME}`:

```json
{
  "mcpServers": {
    "playwright": { "command": "npx", "args": ["@playwright/mcp@latest"] },
    "github": {
      "url": "https://api.githubcopilot.com/mcp/",
      "headers": { "Authorization": "Bearer ${GITHUB_TOKEN}" }
    }
  }
}
```

T3 Code fills in variables when an agent session starts, from the environment T3 Code runs in. On
macOS and Linux it also reads them from your login shell, so an `export` in your shell profile works
for the desktop app too. A server that names a variable that isn't set is left out of the session,
and the server log says which variable.

A key an agent saved shows in the file as an empty value with `"valueRedacted": true`. Leave that
line as it is to keep the key. Keys are stored under the server's name, so after renaming a server,
ask an agent to set its keys again. T3 Code reads a value you write as written: a key typed into the
file reaches the server as written. Header values and OAuth client secrets show hidden in the app,
and the next settings save moves them to the secret store.

Most servers that sign in with OAuth need nothing more: the first agent session that uses one shows
a notice with a **Sign in** button. Some, such as Google's, only accept a client you registered with
them yourself. In Settings → Tools, edit the server and fill in **OAuth client**, or give that
client's ID and secret under `oauth` in the file, the secret as a `${NAME}` variable or saved by an
agent like any other key:

```json
{
  "mcpServers": {
    "gmail": {
      "url": "https://gmailmcp.googleapis.com/mcp/v1",
      "oauth": {
        "clientId": "1234-abc.apps.googleusercontent.com",
        "clientSecret": "${GMAIL_CLIENT_SECRET}"
      }
    }
  }
}
```

T3 Code signs in to such servers itself through its MCP gateway, and every agent that gets your
servers reaches them through T3 Code, which keeps the sign-in out of the agent's config. If an agent
was already signed in to a server you added here, sign in once more in T3 Code. To leave sign-in to
an agent, keep the server in that agent's own config instead.

The gateway also starts your T3 Code command servers on demand, for every agent that gets them. The
first session starts the server and saves the tool list the agent receives. Later sessions in the same project,
including other worktrees, see those tools immediately and start the server on first use.
Changing the server or its environment can require a new list. Servers that return a list
in multiple pages start with every session because the next page can depend on that process.

After 15 minutes, or longer if the server requests it, the next session that uses the server
refreshes the list in the background. If the tool list is empty, more than four hours old,
or the server reported a change and never sent a new list, the next session starts the server
to get a new list. Each session has its own process, so the server can ask for consent again
when it starts. If a connected server exits, the next call starts a new process. If startup
fails, open the command palette and select **Restart agent session**, or start a new thread.

A server stops soon after the agent that used it disconnects, or after about ten minutes if T3 Code
can't tell, and starts again on the next call. Changing or switching off a server stops it in open sessions too;
restart the agent session to use a changed one.
An OpenCode 2 server set by URL starts command servers itself, with every session, and Codex starts
them itself when an administrator manages its settings.

Servers an agent loads from its own config start as that agent starts them; add one to T3 Code to
start it on demand. Claude also handles startup for T3 Code's servers if an administrator manages MCP servers,
your settings allow or deny specific servers, your project sets `env` in Claude settings, or launch
flags change which servers or settings Claude loads.

If a server must start right away, such as to watch files or open a port, edit it in Settings → Tools
and turn on **Start with every session**. A server only one project uses has its
own choice; select the project first.

Set `"enabled": false` on a server to switch it off without removing it. To keep a server from some
providers, untick them in the server's settings, or list their ids in `"disabledProviders"`, such
as `["codex"]`; every other provider still gets it. The names `t3-code` and
`t3-code-direct` are taken by T3 Code's own servers.

These servers come on top of the ones each agent loads from its own config, which T3 Code edits
only when you turn on copies (below). Claude, Codex, Grok Build, OpenCode, GitHub Copilot and the ACP agents (such as Kiro and Antigravity) get
them. An ACP agent that doesn't support URL servers gets only the command ones, plus the servers
T3 Code signed in to through the MCP gateway. OpenCode 1.x gets
them only when T3 Code starts the OpenCode server, not on one set by URL. Muse Code and Pi aren't
supported yet.

The servers in Claude's, Codex's, Cursor's and Antigravity's own configs are listed under **In the
providers' own configs**. **Import** moves one into T3 Code, so every provider gets it and its
switch in T3 Code decides for all of them: T3 Code takes the server out of the provider's config and
turns on copies (below) for that provider, which writes it back as T3 Code's copy. A server with
settings T3 Code doesn't carry (such as Codex's `startup_timeout_sec`), or one the provider's config
couldn't take back, is copied instead and stays in the provider's config too. Other providers that
already have a server by that name keep their own copy and don't get T3 Code's. T3 Code can't run
SSE servers, so those can't be imported.

To use T3 Code's servers outside T3 Code too, turn a provider on in that list. T3 Code copies its
servers into the provider's config, updates the copies when you change a server, and removes them
when you turn the provider off. Secret values are written there as plain text. A server the
provider already has by that name stays the provider's own. A server isn't copied when the
provider's config can't name its `${NAME}` variables (Codex only takes a whole value, such as
`Bearer ${TOKEN}`; Antigravity takes none) or when it uses an `oauth` client; the page says which.
If you edit a copy by hand, T3 Code shows **Update copies**, and puts its own version back the
next time its servers change or it starts.

## Skills

**Settings → Skills & MCP** shows which skills Claude, Codex, Cursor and Antigravity each have, and
keeps them in one folder, `~/.agents/skills`. Codex and Cursor (including Grok Build, which reads
Cursor's folders) load that folder themselves; T3 Code links each skill there into Claude's and
Antigravity's skills folders, and never replaces a skill already there under the same name.

The switch beside a skill moves its folder: off moves it to `~/.agents/skills-disabled`, which no
agent reads, so it's gone for every provider, in T3 Code and outside it; on moves it back. You can
also move folders between the two yourself.

- **Move into this folder** gathers every skill from the providers' own folders. Where several
  providers have a skill by the same name, one copy is kept (the library's, then Claude's, Codex's,
  Cursor's, Antigravity's) and the others move to `<t3-home>/userdata/agent-library/trash`. Flipping
  the switch of a skill still in a provider's folder moves that one skill in. To keep a particular
  provider's copy instead, choose it from the skill's menu.
- **Remove from the library** moves the skill folder to the same trash and removes its links. Move
  the folder back into the library to restore it.
- Skills built into a provider are listed on their own and stay where they are. Skills from a
  plugin are listed under that plugin.

Skills that belong together, such as a set installed from one repository, can share a row: its
switch turns all of them on or off, and the arrow beside the name unfolds them to switch each one.
Groups are listed in `~/.agents/skill-groups.json` by folder name, and you or an agent can add to it:

```json
{
  "groups": [
    {
      "name": "wecomcli",
      "description": "WeCom CLI",
      "skills": ["wecomcli-calendar", "wecomcli-doc"]
    }
  ]
}
```

A skill belongs to the first group that lists it. Refresh the page after editing the file.

`"disabledSkills"` in the settings file still hides skills from agents in T3 Code by name, such as
`"disabledSkills": ["grill-me"]`, for skills outside the library. Only Claude, Codex, OpenCode and
GitHub Copilot apply it. Moving a skill into the library or switching it on or off there takes its
name out of the list, since the folder decides from then on.

## Plugins

**Settings → Skills & MCP → Plugins** lists the plugins Claude, Codex and Antigravity installed.
Each provider installs and updates its own plugins, so they stay in that provider's folders. The
switch beside a plugin changes that provider's own setting, the same one its plugin commands
change, so it holds outside T3 Code too. New agent sessions pick it up.

- Claude: `enabledPlugins` in `~/.claude/settings.json`, for plugins installed for your user. Plugins
  installed for one project aren't listed.
- Codex: `[plugins."<name>@<marketplace>"]` in `~/.codex/config.toml`, written by Codex itself. The
  list comes from Codex, so it includes plugins your account installed remotely.
- Antigravity: `plugins.<name>.enabled` in `~/.gemini/config/config.json`. This reaches the
  Antigravity app and `agy`. Antigravity sessions that T3 Code starts use their own profile and don't
  load these plugins.

Cursor's plugins aren't listed. To install or remove a plugin, use the provider's own commands.

## Shared instructions

**Settings → Skills & MCP → Shared instructions** edits `~/.agents/AGENTS.md`, instructions for
every agent. Turn a provider on to give it a copy in the instructions file it already reads:
`~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, or `~/.gemini/GEMINI.md` for Antigravity. The copy sits
between `T3 CODE SHARED INSTRUCTIONS` markers, and T3 Code never changes the rest of the file.
Turning the provider off removes only the copy. Cursor has no global instructions file, so it gets
the rule `~/.cursor/rules/t3code-shared.mdc`, which it reads in projects inside your home folder.

Saving updates every copy. If you edit `~/.agents/AGENTS.md` somewhere else, the page marks the
copies out of date until you choose **Update copies**. Agent sessions read the copy when they start.

## Per project

Ask an agent to add a server for one project only, or to switch one off there. Select the project
in **Settings → Tools** to see the servers it adds, edit or remove one, or sign in to or out of it. In the
file, `projectSettingsOverrides`, keyed by project id, changes these for one project:

```json
{
  "projectSettingsOverrides": {
    "<project id>": {
      "mcpServers": {
        "linear": { "enabled": false },
        "tracker": { "command": "tracker-mcp" }
      },
      "disabledSkills": { "grill-me": false, "prepare-pr": true }
    }
  }
}
```

A server with a command or URL is added to the project, replacing an environment server of the same
name. One with only `"enabled"` switches an environment server off or on for the project. Under
`disabledSkills`, `true` hides a skill in the project and `false` brings back one the environment
hides by name; a skill switched off in `~/.agents/skills-disabled` can't be brought back per
project.

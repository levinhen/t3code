# Product usage data

This build of T3 Code sends no product usage events and no relay traces. To opt in, set
`T3CODE_TELEMETRY_ENABLED=true` in the server's environment before starting it; the rest of this
section describes what it then sends.

The T3 Code server sends product usage events to T3 Code's own endpoint at `ingest.t3.codes`,
associated with a hashed account or installation identifier. To count how many installations one person
uses, the server also sends hashed account identifiers: your T3 Connect account, your OpenAI and
Claude accounts when you are signed in, and a random identifier for each device that connects. The endpoint keeps a copy of each
event and forwards events to PostHog. Events include the provider, model, reasoning effort,
permission mode, turn and request results, duration, release channel, and token counts when
available. Child-agent token counts are reported separately from the main agent's. Events include
the model ID the provider used, including custom models and models served by a custom endpoint.

Product events do not include prompts, responses, file contents, authentication tokens, conversation IDs,
raw provider events, or child-agent output. [Agent feedback](#agent-feedback) stays on your machine
and is never sent.

## Agent feedback

Agent feedback lets agents write down problems they hit in T3 Code: a T3 tool or `t3` command that
did not do what they expected, a confusing instruction, or a missing capability. Reports are saved
on the machine that runs the agent and are never sent anywhere. Choose a mode in **Agent feedback**
in **Settings > Maintenance**:

- **Off**, the default: agents do not see the feedback tools, and `t3 feedback` stops with a
  message pointing to that setting.
- **When I ask**: agents save a report only when you ask them to, about anything in T3 Code.
- **Automatic**: agents also save reports about T3 Code problems they hit on their own, such as a
  T3 tool that failed and made them find another way. These reports carry no outline and no
  message text, and are saved without asking you. `t3 feedback --kind bug --subject "t3 thread send" --expected "…" --actual "…"`
  saves one the same way, so it works only in this mode.

When you ask your agent for a report, in either mode, T3 Code shows it in the thread as a card with
exactly what would be saved, and saves it only if you press **Save**. The agent carries on without
waiting and never learns your answer. The card stays open until you answer it, even after the turn
ends or the server restarts; **Discard** saves nothing. Only someone who can run agents on that
machine can answer the card; people on a guest link cannot.

Each report has the kind of problem, the T3 tool or command it concerns (or `general`), and up to
300 characters each of expected behavior, actual behavior, and workaround, written by the agent,
which is told not to quote your messages or code. A report you approved carries an outline of the
turns the problem spans, and of at least the last 5: who spoke, how long each message was, and
which tools ran, whether they worked, and how long they took. Turn on **Include the conversation**
in the card to add the text of your messages and the agent's replies in those turns, up to 1,000
characters per message and 16 KB in all. File paths, your user name, machine name, project title,
branch, git remote, and anything that looks like a key, token, or email address are removed before
a report is saved. An agent can show you at most 3 report cards and save 3 reports on its own per
turn, and `t3 feedback` can save at most 10 an hour.

### Analyze reports

To have an agent read new reports, choose a project under **Analyze reports in**, below the mode,
and how often: **Weekly**, the default, or **Daily**. The server checks for new reports when it
starts and every hour after; the check itself runs no agent. When there are new reports and no
analysis started in the last day or week, it starts a thread in that project with the project's
default model. The agent reads the reports, the code, and the threads they came from, and replies
with an analysis: what goes wrong, the likely cause, and suggested fixes by priority. It is told not
to change any files. Each report is analyzed once; the first analysis starts within an hour of
choosing a project.

`t3 feedback list` shows recent reports, the thread each came from, and the thread that analyzed
it; `t3 feedback list --json` shows exactly what each one holds.

## Relay connection diagnostics

T3 Code sends relay connection traces to Axiom to diagnose T3 Connect connectivity. These are
separate from product events. Depending on the client version, traces can include connection
timings, environment identifiers and the connected machine's name. Failed spans can include error
messages and stack traces; error text can quote a value the app was handling.

Product events and relay tracing from the server stay off unless `T3CODE_TELEMETRY_ENABLED=true`
is in its environment. Relay tracing also stays off when `T3CODE_OTEL_SDK_DISABLED` or
`OTEL_SDK_DISABLED` turns OpenTelemetry export off.

An administrator can turn product events and relay tracing off in the server and desktop app with
a [managed policy](./managed-policy.md#other-capabilities). This does not control traces sent by
separate browser or mobile clients.

The desktop app reads `T3CODE_TELEMETRY_ENABLED` from your shell profile (for example `~/.zshrc`) on macOS and
Linux, so export it there and restart the app. On Windows, set it as a user environment variable.

The web app in a browser, including one the `t3` CLI opens, sends no relay traces.

## Mobile app diagnostics

With **Send crash reports** on, when the iOS or Android app crashes or hits an error, it sends a report to T3 Code: the error
message, the stack trace, the app version, and the device model and OS version. Each launch also
sends startup timings, and every report carries a random ID for the install. Reports go through
the T3 Connect relay to Axiom. They do not include your threads, prompts, or connection details,
but an error message can quote a value the app was handling.

They are off until you turn on **Send crash reports** in **Settings > About T3 Code > Diagnostics**.

The mobile app also sends relay connection traces when its build has tracing configured. These
carry an identifier for the current app session. **Send crash reports** does not control these
traces, and the mobile app has no separate relay tracing toggle. Server environment variables and
managed policy do not disable mobile tracing.

## Agent activity for mobile notifications

When **Publish agent activity** is enabled on a host, it sends project and thread titles, model
names, activity status, and environment and thread identifiers to the T3 Connect relay for
[mobile notifications and live activities](./mobile-notifications.md). This is separate from
product events and relay diagnostics. The telemetry opt-out does not disable it.

To stop publishing, turn off **Publish agent activity** under **Settings > Sharing & access** on
the host. Turning off notifications on a phone controls that phone's alerts, not the host's
publishing setting.

## Export diagnostics to your own receiver

To send traces, metrics, or logs to an OpenTelemetry receiver, open
**Settings > Maintenance > Diagnostics**, select an environment, and enter each signal's OTLP HTTP
endpoint under **OpenTelemetry export** (for example `http://localhost:4318/v1/traces`). Save, then
restart that environment's server. The receiver must be reachable from the server's machine.
**Test** sends an empty export from the server to check an endpoint before or after you save it;
saved endpoints are checked when the section opens. Checks send authentication headers only to
the signal's currently running endpoint and do not follow redirects. To check a new endpoint
that requires authentication, save it and restart the server first.

`T3CODE_OTLP_*_URL` and standard `OTEL_EXPORTER_OTLP_*` environment variables override the saved
settings. An overridden signal shows **Set by environment** and names the variable that set it, and its
**Test** checks the running endpoint instead of the field. For endpoints saved here or set with `T3CODE_OTLP_*_URL`, set `T3CODE_OTLP_HEADERS` for
receivers that need authentication and `T3CODE_OTLP_PROTOCOL=http/protobuf` for receivers that do
not accept JSON. An endpoint set with `OTEL_EXPORTER_OTLP_*` takes its headers and protocol from
`OTEL_EXPORTER_OTLP_HEADERS` and `OTEL_EXPORTER_OTLP_PROTOCOL` instead.

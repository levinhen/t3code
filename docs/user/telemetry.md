# Product usage data and diagnostics

This build of T3 Code sends no product usage events and no relay traces by default. To opt in, set `T3CODE_TELEMETRY_ENABLED=true` in the server's environment before starting it; the sections below describe what it then sends. Prompts, responses, file contents, and credentials are never included. [Agent feedback](#agent-feedback) stays on your machine and is never sent.

## Product usage events

The server sends usage events to `ingest.t3.codes` under a hashed random install ID (plus a hashed T3 Connect account ID when signed in, and random client device IDs). Events contain provider, catalog model name (non-catalog models report as custom), reasoning effort, permission mode, turn/request outcome, duration, release channel, and token counts.

## Telemetry controls

- **Server / CLI**: Off by default in this build. Set `T3CODE_TELEMETRY_ENABLED=true` before starting to opt in; `T3CODE_TELEMETRY_ENABLED=false` or `DO_NOT_TRACK=1` keeps telemetry off (`DO_NOT_TRACK=1` takes precedence). CI environments (`CI`, `GITHUB_ACTIONS`, `GITLAB_CI`, `JENKINS_URL`) also disable telemetry by default unless `T3CODE_TELEMETRY_ENABLED=true`.
- **Desktop app**: Export `T3CODE_TELEMETRY_ENABLED=true` (or `false` / `DO_NOT_TRACK=1`) in your shell profile (macOS/Linux) or user environment variables (Windows) and restart.
- **Managed policy**: Administrators can set `"telemetry": false` in [managed policy](./managed-policy.md#other-capabilities) for servers and desktop apps.
- **Mobile app**: Toggle **Send crash reports** (off by default in this build) and **Send connection traces** separately in **Settings → About T3 Code → Diagnostics**.

## Relay connection diagnostics

T3 Connect sends connection timings, request paths, environment/thread IDs, and error types (no addresses, logs, or stack frames) to Axiom. Disabled by the server telemetry opt-outs above or by `T3CODE_OTEL_SDK_DISABLED` / `OTEL_SDK_DISABLED`.

Product events and relay tracing from the server stay off unless `T3CODE_TELEMETRY_ENABLED=true` is set, and relay tracing also stays off when `T3CODE_OTEL_SDK_DISABLED` or `OTEL_SDK_DISABLED` disables OpenTelemetry export. The web app in a browser, including one the `t3` CLI opens, sends no relay traces.

## Agent feedback

Optional tool for agents to record T3 Code bugs, confusing instructions, or missing capabilities. In this build, reports are saved locally on the machine running the agent and are never sent anywhere. Configure in **Settings → Maintenance → Agent feedback**:

- **Off** (default): Feedback tools and `t3 feedback` are disabled.
- **When I ask**: Agents save a report only when you ask, shown as an interactive approval card (**Save** / **Discard**) before anything is saved.
- **Automatic**: Also saves minimal automated reports locally without asking (problem kind + tool/command name only—no text or conversation) when an agent hits a T3 tool failure; enables `t3 feedback` CLI reporting (up to 10/hour).

Approval cards show exact payloads (expected/actual/workaround, turn outline with no text, and optional **Include the conversation** up to 16 KB). File paths, usernames, hostnames, project titles, branches, git remotes, and secret-like strings are scrubbed before saving. Only someone who can run agents on that machine can answer the card.

### Analyze reports

To have an agent review new local reports, choose your T3 Code source checkout under **Run the analysis in** and a cadence (**Weekly**, default, or **Daily**). Reports from every project are analyzed; the project you choose is only where the agent runs, because it reads T3 Code's source. When new reports exist and the interval has elapsed, the server starts a read-only analysis thread in that project using its default model to identify root causes and prioritized fixes. The model also sees counts of failed T3 tool calls across threads, grouped by tool, provider, and a scrubbed first line of the error. This includes failures agents never reported. Each report is analyzed once. Inspect reports and their analysis threads with `t3 feedback list [--json]`.

## Mobile app diagnostics

Crash reports stay off until you enable **Send crash reports** in **Settings → About T3 Code → Diagnostics**. When enabled, crash reports send the error message, stack trace, startup timings, app version, device model, OS version, and a random install ID through the T3 Connect relay to Axiom (no threads, prompts, or connection details). Toggle **Send connection traces** separately in the same Diagnostics screen.

## Agent activity for mobile notifications

**Settings → Sharing & access → Publish agent activity** sends project/thread titles, model names, and turn status to the T3 Connect relay for [mobile notifications and live activities](./mobile-notifications.md). This is independent of telemetry—turn it off directly on the host if you don't want it.

## Export diagnostics to your own OpenTelemetry receiver

Open **Settings → Maintenance → Diagnostics** (per environment) and enter OTLP HTTP endpoints (e.g. `http://localhost:4318/v1/traces`), save, and restart the server. Use **Test** to verify connectivity.

`T3CODE_OTLP_*_URL` and standard `OTEL_EXPORTER_OTLP_*` env vars override saved settings (use `T3CODE_OTLP_HEADERS` / `T3CODE_OTLP_PROTOCOL=http/protobuf` or the standard `OTEL_EXPORTER_OTLP_*` equivalents for auth and protobuf). Saved endpoints are sent without headers (neither `T3CODE_OTLP_HEADERS` nor `OTEL_EXPORTER_OTLP_*HEADERS`). For a collector that needs auth headers, set its endpoint with `T3CODE_OTLP_*_URL` plus `T3CODE_OTLP_HEADERS`, or with `OTEL_EXPORTER_OTLP_ENDPOINT` / `OTEL_EXPORTER_OTLP_<SIGNAL>_ENDPOINT` plus the matching `OTEL_EXPORTER_OTLP_[<SIGNAL>_]HEADERS`.

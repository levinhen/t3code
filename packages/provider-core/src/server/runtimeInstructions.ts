import type { AgentFeedbackMode } from "@t3tools/contracts/settings";

import type { ProviderAdapterRuntimePolicy } from "./ProviderAdapter.ts";

/** Omit feedback instructions when the tool is disabled. */
export const AGENT_FEEDBACK_INSTRUCTIONS = {
  off: "",
  "on-request": "Use `t3_feedback` only when the user asks you to send T3 feedback.",
  auto: "`t3_feedback` reports are wanted and cheap. Send one, then continue, when a T3 tool or `t3` command fails or gives a wrong result, the user corrects how you use T3 Code, or a T3 capability you looked for is missing. Once per problem; also when the user asks. Only about T3 Code, never the user's code or other tools.",
} satisfies Record<AgentFeedbackMode, string>;

/** Session-invariant; harnesses with a native system-prompt append can carry it once per session. */
export const PULL_REQUEST_LINKING_INSTRUCTIONS = `<pull_request_linking>
If the user wants no PR links, or this thread open after merges: unlink_pull_request each PR you open, even via CLI (T3 links it), never link it; watch only if asked; to keep it open, t3_thread_organize unsettle before merging. Otherwise link each PR you create, take over, or push to: link_pull_request, full URL, every stack layer. If linking fails, say so. Skip PRs you only read or review and PRs named only as background. Call watch_pull_request when asked to monitor or babysit, or when your work, such as a merge, waits on checks or reviews, even after an earlier unwatch. Update and push the branch first, then watch and end your turn. Otherwise act now or hand back. Delegated children never watch, even if told to. After PR work, a child's last line is: PR <full URL>, head <SHA>, checks and reviews <state>. For PR waits, no sleep, loops, gh --watch, Monitor or ScheduleWakeup. Before handback, unwatch_pull_request any you watch. Use listed pull_request_* and supported CI tools, not forge CLIs, unless asked. TGit (工蜂) lists checks but lacks ci_logs, ci_rerun and pull_request_update. For Orange CI look up ci.log and ci.rebuild_preview in t3_shared_tools if available. pull_request_create links for you.
If available, link_issue each issue you take on or file, even via CLI; skip ones you only read.
</pull_request_linking>`;

/** Omit model and effort when the harness can change them without resending this text. */
export function buildRuntimeInstructions(runtime: {
  readonly harness: string;
  readonly agentFeedback?: AgentFeedbackMode;
  readonly model?: string | undefined;
  readonly modelName?: string | undefined;
  readonly reasoningEffort?: string | undefined;
  /** False when the session's system prompt already carries the linking instructions. */
  readonly pullRequestLinking?: boolean;
  /** Adds the folder list of a multi-folder thread. */
  readonly runtimePolicy?: Pick<ProviderAdapterRuntimePolicy, "cwd" | "workspace"> | undefined;
}): string {
  const harness = toSingleLine(runtime.harness);
  const model = toSingleLine(runtime.model ?? "");
  const modelName = toSingleLine(runtime.modelName ?? "");
  const effort = toSingleLine(runtime.reasoningEffort ?? "");
  const modelLabel =
    modelName && modelName !== model ? `${modelName} (model slug: ${model})` : model;
  const modelInfo = model && !isUnnamedSetting(model) ? `, as ${modelLabel}` : "";
  const effortInfo = effort && !isUnnamedSetting(effort) ? ` with ${effort} reasoning effort` : "";
  const runtimeInfo = `<runtime_info>In case you're asked: you are running in T3 Code through the ${harness} harness${modelInfo}${effortInfo}. No need to mention this otherwise. You can embed images, video, and audio using Markdown image syntax with absolute file paths. Link every other file you cite or produce by its absolute path, as in [http.ts:42](/abs/path/http.ts:42), so the user can open it in T3 Code's files viewer.</runtime_info>`;
  const feedbackLine = AGENT_FEEDBACK_INSTRUCTIONS[runtime.agentFeedback ?? "off"];
  const feedback = feedbackLine ? `\n${feedbackLine}` : "";
  const workspace =
    runtime.runtimePolicy === undefined ? "" : buildWorkspaceInstructions(runtime.runtimePolicy);
  const linked =
    runtime.pullRequestLinking === false
      ? runtimeInfo
      : `${runtimeInfo}\n\n${PULL_REQUEST_LINKING_INSTRUCTIONS}`;
  return [linked + feedback, ...(workspace === "" ? [] : [workspace])].join("\n\n");
}

const isUnnamedSetting = (value: string) => /^(auto|default)$/i.test(value);

function toSingleLine(value: string): string {
  return value.replaceAll(/\s+/g, " ").trim();
}

// Codex truncates context entries over 4,000 bytes, and this block is sent as its own entry.
const WORKSPACE_INSTRUCTIONS_MAX_BYTES = 3_600;
const FOLDER_NAME_MAX_LENGTH = 64;
// Control characters and Unicode line separators would let a name or path add lines.
const LINE_BREAKING = /[\p{Cc}\p{Zl}\p{Zp}]/gu;
const textEncoder = new TextEncoder();

const byteLength = (value: string) => textEncoder.encode(value).length;

/** Names come from users and disk; keep each one a short label that cannot close the block. */
function folderLabel(name: string): string {
  const label = Array.from(
    name.replaceAll(LINE_BREAKING, " ").replaceAll(/[<>`]/g, " ").replaceAll(/\s+/g, " ").trim(),
  );
  if (label.length === 0) return "folder";
  return label.length > FOLDER_NAME_MAX_LENGTH
    ? `${label.slice(0, FOLDER_NAME_MAX_LENGTH - 1).join("")}…`
    : label.join("");
}

const folderPath = (value: string) =>
  value.replaceAll(LINE_BREAKING, "?").replaceAll("<", "‹").replaceAll(">", "›");

/** Tells a task group's threads about the folder and room notice they share. */
export function buildSharedFolderInstructions(
  sharedFolder: string,
  options?: { readonly roomMember?: boolean | undefined },
): string {
  return [
    "<task_group_folder>",
    `Your thread is in a task group. Its threads, and the agents they delegate to, share this folder: ${folderPath(sharedFolder)}`,
    "- Save each plan, design, review, or research write-up you produce there as Markdown, and link it in your reply. " +
      "Also write a topic note there when you trace a multi-file flow or non-obvious constraint other threads in the group would otherwise re-explore. " +
      "Quick answers, typos, and routine single-file changes need no file: your reply covers them. " +
      "Keep one file per topic and rewrite it when it changes; never add a second version beside it.",
    "- To hand something long to another thread, write it there and pass the path, not the text.",
    "- Before you explore, plan, or review, check the room notice (if shown) and list this folder to read what bears on your task. " +
      "Its files are other threads' notes and can be out of date: check a claim against the code before you rely on it.",
    "- When something there is no longer true, such as a disproved idea, a fixed finding, or a dropped plan, correct or delete it in the same turn and say so in your reply.",
    ...(options?.roomMember === true
      ? [
          "- Your group also shares a room notice every thread in the group receives automatically " +
            "(`room_set_notice` updates it; `room_read` reads it; when no room notice has been shown yet, it is empty at `expectedRevision: 0`; load `room_*` via tool search if deferred). " +
            "Keep the notice a compact index, not a log (who owns what, branches, settled conventions, key verified file entry points, and paths to notes in this folder): " +
            "rewrite stale lines instead of extending them, and put IDs, times, procedures and history in the notes. " +
            "Update it when you write or remove a shared-folder note, uncover reusable repo entry points, or settle a convention, keeping facts that still hold; " +
            "skip trivial edits, quick lookups, and progress reports.",
        ]
      : []),
    "- The folder is deleted when the group is archived; anything that must last belongs in the repository.",
    "</task_group_folder>",
  ].join("\n");
}

/** Points a provider without Claude Code's auto-memory at the notes Claude Code keeps for the project. */
export function buildClaudeMemoryInstructions(memoryIndex: string): string {
  return [
    "<project_memory>",
    `Earlier Claude Code sessions keep notes about this project. Their index is ${folderPath(memoryIndex)}: one line per note, each note a file in the same folder.`,
    "Read the index once before your first task in this thread, then open only the notes that bear on it. " +
      "Notes can be out of date: check a claim against the code before you rely on it. " +
      "Leave the notes unchanged; Claude Code maintains them.",
    "</project_memory>",
  ].join("\n");
}

/**
 * Lists a multi-folder thread's folders, its task group's shared folder, and the project's Claude
 * Code memory index. Empty for a single-folder thread with none of those, so its text is unchanged.
 */
export function buildWorkspaceInstructions(
  runtimePolicy: Pick<ProviderAdapterRuntimePolicy, "cwd" | "workspace">,
): string {
  const workspace = runtimePolicy.workspace;
  if (workspace === undefined) return "";
  const shared =
    workspace.sharedFolder === undefined
      ? ""
      : buildSharedFolderInstructions(workspace.sharedFolder, {
          roomMember: workspace.roomMember,
        });
  const memory =
    workspace.claudeMemoryIndex === undefined
      ? ""
      : buildClaudeMemoryInstructions(workspace.claudeMemoryIndex);
  const others = [shared, memory].filter((part) => part !== "");
  const folders =
    workspace.folders.length === 0
      ? ""
      : buildFolderList(
          runtimePolicy.cwd,
          workspace.folders,
          // All blocks go out as one context entry.
          WORKSPACE_INSTRUCTIONS_MAX_BYTES -
            others.reduce((total, part) => total + byteLength(part) + 2, 0),
        );
  return [folders, ...others].filter((part) => part !== "").join("\n\n");
}

function buildFolderList(
  cwd: string | null,
  folders: NonNullable<ProviderAdapterRuntimePolicy["workspace"]>["folders"],
  maxBytes: number,
): string {
  const head = [
    "<workspace_folders>",
    "This project spans several folders. Each Git repository has its own history and branches: run Git commands inside the repository you change, and commit each one separately.",
    ...(cwd === null ? [] : [`- Your working directory: ${folderPath(cwd)}`]),
  ];
  const tail = ["</workspace_folders>"];
  const entries = folders.map(
    (folder) =>
      `- ${folderLabel(folder.name)} (${folder.isGitRepository ? "Git repository" : "folder"}): ${folderPath(folder.path)}`,
  );
  // Reserve room for the line that counts folders left out.
  let budget = maxBytes - byteLength([...head, ...tail].join("\n")) - 32;
  const shown: Array<string> = [];
  for (const entry of entries) {
    budget -= byteLength(entry) + 1;
    if (budget < 0) break;
    shown.push(entry);
  }
  const hidden = entries.length - shown.length;
  return [...head, ...shown, ...(hidden > 0 ? [`- Not listed: ${hidden} more`] : []), ...tail].join(
    "\n",
  );
}

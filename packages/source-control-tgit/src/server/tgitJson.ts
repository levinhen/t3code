import type {
  PullRequestActor,
  PullRequestCheckStatus,
  PullRequestChecksState,
  PullRequestComment,
  PullRequestCommit,
  PullRequestLabel,
  PullRequestMergeability,
  PullRequestOmittedFileStat,
  PullRequestOverviewThread,
  PullRequestReviewDecision,
  PullRequestReviewThread,
  PullRequestState,
  PullRequestThreadComment,
} from "@t3tools/contracts";
import type {
  ProviderChangeRequest,
  ProviderCheck,
} from "@t3tools/source-control-core/server/PullRequestProvider";
import { toIsoUtc, trimOptionalString } from "@t3tools/source-control-core/server/pullRequestUtils";
import * as Schema from "effect/Schema";

import { definition } from "../shared/definition.ts";

// TGit's API is GitLab's v3 dialect: merge requests are addressed by their global `id`, numbered
// by `iid`, and every optional field may arrive as null.
const optional = <S extends Schema.Top>(schema: S) => Schema.optional(Schema.NullOr(schema));

const RawUser = Schema.Struct({
  id: optional(Schema.Int),
  username: Schema.String,
  name: optional(Schema.String),
  avatar_url: optional(Schema.String),
});
type RawUser = typeof RawUser.Type;

// Lists give each reviewer's account fields and `review_state`; the single read nests the
// account in `user` and names the verdict `state`.
const RawReviewer = Schema.Struct({
  ...RawUser.fields,
  username: optional(Schema.String),
  type: optional(Schema.String),
  state: optional(Schema.String),
  review_state: optional(Schema.String),
  user: optional(RawUser),
});
type RawReviewer = typeof RawReviewer.Type;

function reviewerAccount(reviewer: RawReviewer): RawUser | null {
  if (reviewer.user != null) return reviewer.user;
  return reviewer.username ? { ...reviewer, username: reviewer.username } : null;
}

function reviewerVerdict(reviewer: RawReviewer): string | null {
  return reviewer.review_state ?? (reviewer.user != null ? reviewer.state : null) ?? null;
}

export const RawMergeRequest = Schema.Struct({
  id: Schema.Int,
  iid: Schema.Int,
  title: Schema.String,
  description: optional(Schema.String),
  state: Schema.String,
  source_branch: Schema.String,
  target_branch: Schema.String,
  source_project_id: optional(Schema.Int),
  target_project_id: optional(Schema.Int),
  created_at: Schema.String,
  updated_at: optional(Schema.String),
  resolved_at: optional(Schema.String),
  merge_status: optional(Schema.String),
  commit_check_state: optional(Schema.String),
  work_in_progress: optional(Schema.Boolean),
  merge_commit_sha: optional(Schema.String),
  labels: optional(Schema.Array(Schema.String)),
  author: optional(RawUser),
  assignee: optional(RawUser),
  necessary_reviewers: optional(Schema.Array(RawReviewer)),
  suggestion_reviewers: optional(Schema.Array(RawReviewer)),
  // Only the single read by iid names the commits.
  source_commit: optional(Schema.String),
  target_commit: optional(Schema.String),
  base_commit: optional(Schema.String),
});
export type RawMergeRequest = typeof RawMergeRequest.Type;

export const RawMergeRequestList = Schema.Array(RawMergeRequest);

export const RawChangedFile = Schema.Struct({
  old_path: Schema.String,
  new_path: Schema.String,
  diff: optional(Schema.String),
  new_file: optional(Schema.Boolean),
  renamed_file: optional(Schema.Boolean),
  deleted_file: optional(Schema.Boolean),
  is_too_large: optional(Schema.Boolean),
  is_collapse: optional(Schema.Boolean),
  additions: optional(Schema.Int),
  deletions: optional(Schema.Int),
});
export type RawChangedFile = typeof RawChangedFile.Type;

export const RawChangedFileList = Schema.Array(RawChangedFile);

export const RawChanges = Schema.Struct({
  files: optional(Schema.Array(RawChangedFile)),
});

const RawPosition = Schema.Struct({
  left_line_num: optional(Schema.Int),
  right_line_num: optional(Schema.Int),
  new_path: optional(Schema.String),
  old_path: optional(Schema.String),
});

export const RawNote = Schema.Struct({
  id: Schema.Int,
  parent_id: optional(Schema.Int),
  body: optional(Schema.String),
  author: optional(RawUser),
  created_at: Schema.String,
  updated_at: optional(Schema.String),
  system: optional(Schema.Boolean),
  resolve_state: optional(Schema.Int),
  file_path: optional(Schema.String),
  note_position: optional(
    Schema.Struct({
      origin_position: optional(RawPosition),
      latest_position: optional(RawPosition),
    }),
  ),
});
export type RawNote = typeof RawNote.Type;

export const RawCommit = Schema.Struct({
  id: Schema.String,
  title: optional(Schema.String),
  message: optional(Schema.String),
  author_name: optional(Schema.String),
  committed_date: optional(Schema.String),
  created_at: optional(Schema.String),
});

export const RawReview = Schema.Struct({ state: optional(Schema.String) });

const RawCommitStatus = Schema.Struct({
  id: optional(Schema.Int),
  state: Schema.String,
  context: optional(Schema.String),
  description: optional(Schema.String),
  target_url: optional(Schema.String),
  block: optional(Schema.Boolean),
  updated_at: optional(Schema.String),
});

export const RawCommitStatusList = Schema.Array(RawCommitStatus);

export const RawCurrentUser = Schema.Struct({ id: Schema.Int, username: Schema.String });

/** TGit writes offsets as `+0000`; the rest of the app compares ISO strings in UTC. */
export function tgitTime(value: string): string {
  return toIsoUtc(value.trim().replace(/([+-]\d{2})(\d{2})$/u, "$1:$2"));
}

export function toActor(user: RawUser | null | undefined): PullRequestActor | null {
  const login = trimOptionalString(user?.username);
  if (user == null || login === null) return null;
  return {
    login,
    name: trimOptionalString(user.name),
    // Some avatars come without a scheme, as `git.woa.com/uploads/...`.
    avatarUrl: avatarUrl(user.avatar_url),
  };
}

function avatarUrl(value: string | null | undefined): string | null {
  const url = trimOptionalString(value);
  if (url === null) return null;
  return /^https?:\/\//iu.test(url) ? url : /^[\w.-]+\//u.test(url) ? `https://${url}` : null;
}

export function toState(state: string): PullRequestState {
  switch (state) {
    case "merged":
      return "merged";
    case "closed":
      return "closed";
    default:
      // `opened`, `reopened`, and `locked` (a merge in progress).
      return "open";
  }
}

function toMergeability(status: string | null | undefined): PullRequestMergeability {
  if (status === "can_be_merged") return "mergeable";
  if (status === "cannot_be_merged") return "conflicting";
  return "unknown";
}

function toChecksState(state: string | null | undefined): PullRequestChecksState | null {
  switch (state) {
    case "success":
      return "passing";
    case "pending":
    case "running":
      return "pending";
    case "failure":
    case "failed":
    case "error":
      return "failing";
    default:
      return null;
  }
}

const CHANGES_REQUESTED = new Set(["change_required", "change_denied", "denied"]);

/** The review's own state; reviewer rows alone cannot tell whether the approval rules are met. */
export function toReviewDecision(
  state: string | null | undefined,
): PullRequestReviewDecision | null {
  if (state === "approved") return "approved";
  if (state === "approving") return "review-required";
  return state != null && CHANGES_REQUESTED.has(state) ? "changes-requested" : null;
}

function reviewers(raw: RawMergeRequest) {
  return [...(raw.necessary_reviewers ?? []), ...(raw.suggestion_reviewers ?? [])];
}

function labels(raw: RawMergeRequest): ReadonlyArray<PullRequestLabel> {
  return (raw.labels ?? []).flatMap((name) => {
    const trimmed = name.trim();
    return trimmed.length > 0 ? [{ name: trimmed, color: null }] : [];
  });
}

export function toChangeRequest(
  raw: RawMergeRequest,
  target: { readonly host: string; readonly repository: string },
): ProviderChangeRequest {
  const state = toState(raw.state);
  const resolvedAt = raw.resolved_at ? tgitTime(raw.resolved_at) : null;
  const createdAt = tgitTime(raw.created_at);
  const checksState = toChecksState(raw.commit_check_state);
  const reviewDecision = reviewers(raw).some((reviewer) =>
    CHANGES_REQUESTED.has(reviewerVerdict(reviewer) ?? ""),
  )
    ? ("changes-requested" as const)
    : null;
  return {
    number: raw.iid,
    title: raw.title.trim() || `!${raw.iid}`,
    url:
      definition.changeRequestUrl({ ...target, number: raw.iid }) ??
      `https://${target.host}/${target.repository}/merge_requests/${raw.iid}`,
    author: toActor(raw.author),
    headBranch: raw.source_branch,
    baseBranch: raw.target_branch,
    state,
    isDraft: raw.work_in_progress === true,
    mergeability: state === "open" ? toMergeability(raw.merge_status) : "unknown",
    // The list carries no line counts; the detail read fills them in.
    additions: 0,
    deletions: 0,
    createdAt,
    updatedAt: raw.updated_at ? tgitTime(raw.updated_at) : createdAt,
    mergedAt: state === "merged" ? resolvedAt : null,
    closedAt: state === "closed" ? resolvedAt : null,
    reviewRequestLogins: reviewers(raw).flatMap((reviewer) => {
      const login = trimOptionalString(reviewerAccount(reviewer)?.username);
      return reviewerVerdict(reviewer) === "approving" && login !== null ? [login] : [];
    }),
    labels: labels(raw),
    ...(reviewDecision === null ? {} : { reviewDecision }),
    ...(checksState === null ? {} : { checksState }),
  };
}

export function toReviewers(raw: RawMergeRequest): ReadonlyArray<PullRequestActor> {
  const seen = new Set<string>();
  return reviewers(raw).flatMap((reviewer) => {
    const actor = toActor(reviewerAccount(reviewer));
    if (actor === null || seen.has(actor.login)) return [];
    seen.add(actor.login);
    return [actor];
  });
}

function toCheckStatus(state: string): PullRequestCheckStatus {
  switch (state) {
    case "success":
      return "success";
    case "pending":
    case "running":
      return "pending";
    case "canceled":
    case "cancelled":
      return "cancelled";
    default:
      return "failure";
  }
}

/** Statuses arrive newest first; a rerun reposts its context, so the first of each wins. */
export function toChecks(
  statuses: ReadonlyArray<typeof RawCommitStatus.Type>,
): ReadonlyArray<ProviderCheck> {
  const seen = new Set<string>();
  return statuses.flatMap((status) => {
    const name = trimOptionalString(status.context) ?? `check-${status.id ?? seen.size + 1}`;
    if (seen.has(name)) return [];
    seen.add(name);
    return [
      {
        name,
        status: toCheckStatus(status.state),
        description: trimOptionalString(status.description),
        url: trimOptionalString(status.target_url),
        ...(status.block === true ? { required: true } : {}),
      },
    ];
  });
}

export function toCommit(raw: typeof RawCommit.Type): PullRequestCommit {
  const date = raw.committed_date ?? raw.created_at;
  const headline =
    trimOptionalString(raw.title) ?? trimOptionalString(raw.message?.split("\n", 1)[0]) ?? "";
  const author = trimOptionalString(raw.author_name);
  return {
    oid: raw.id,
    messageHeadline: headline,
    committedDate: date ? tgitTime(date) : "1970-01-01T00:00:00.000Z",
    ...(author === null ? {} : { authors: [{ login: author, name: author, avatarUrl: null }] }),
  };
}

interface TGitConversation {
  readonly comments: ReadonlyArray<PullRequestComment>;
  readonly reviewThreads: ReadonlyArray<PullRequestReviewThread>;
  readonly overviewThreads: ReadonlyArray<PullRequestOverviewThread>;
}

/**
 * Replies name their thread's first note in `parent_id`. A thread on a file becomes a review
 * thread, an overview note that collected replies or a resolve state becomes an overview thread,
 * and any other note stays a plain comment. System notes ("Added 1 commit") are dropped.
 */
export function toConversation(
  notes: ReadonlyArray<RawNote>,
  changeRequestUrl: string,
): TGitConversation {
  const human = notes.filter((note) => note.system !== true);
  const replies = new Map<number, RawNote[]>();
  const roots: RawNote[] = [];
  const ids = new Set(human.map((note) => note.id));
  for (const note of human) {
    if (note.parent_id != null && ids.has(note.parent_id)) {
      const list = replies.get(note.parent_id);
      if (list === undefined) replies.set(note.parent_id, [note]);
      else list.push(note);
    } else {
      roots.push(note);
    }
  }
  const byTime = (left: RawNote, right: RawNote) =>
    tgitTime(left.created_at).localeCompare(tgitTime(right.created_at));
  const threadComment = (note: RawNote): PullRequestThreadComment => ({
    id: String(note.id),
    author: toActor(note.author),
    body: note.body ?? "",
    createdAt: tgitTime(note.created_at),
    url: `${changeRequestUrl}#note_${note.id}`,
  });

  const comments: PullRequestComment[] = [];
  const reviewThreads: PullRequestReviewThread[] = [];
  const overviewThreads: PullRequestOverviewThread[] = [];
  for (const root of roots.toSorted(byTime)) {
    const thread = [root, ...(replies.get(root.id) ?? []).toSorted(byTime)];
    const path = trimOptionalString(root.file_path);
    // 0 is "default": a note nobody asked to resolve.
    const resolvable = (root.resolve_state ?? 0) !== 0;
    const base = {
      id: String(root.id),
      isResolved: root.resolve_state === 2,
      comments: thread.map(threadComment),
      canResolve: false,
    };
    if (path !== null) {
      const latest = root.note_position?.latest_position;
      const position = latest ?? root.note_position?.origin_position;
      const right = position?.right_line_num ?? 0;
      const left = position?.left_line_num ?? 0;
      reviewThreads.push({
        ...base,
        path: trimOptionalString(latest?.new_path) ?? path,
        line: right > 0 ? right : left > 0 ? left : null,
        side: right > 0 || left <= 0 ? "right" : "left",
        isOutdated: root.note_position != null && latest == null,
      });
    } else if (thread.length > 1 || resolvable) {
      overviewThreads.push({ ...base, path: null, line: null, side: "right", isOutdated: false });
    } else {
      comments.push({
        id: String(root.id),
        kind: "issue-comment",
        author: toActor(root.author),
        body: root.body ?? "",
        createdAt: tgitTime(root.created_at),
        url: `${changeRequestUrl}#note_${root.id}`,
        path: null,
        reviewState: null,
      });
    }
  }
  return { comments, reviewThreads, overviewThreads };
}

const QUOTE_NEEDED = /[\s"\\]/u;
const gitPath = (path: string) => (QUOTE_NEEDED.test(path) ? JSON.stringify(path) : path);

/**
 * One unified patch from the per-file diffs. TGit usually sends each file's own `diff --git`
 * header; a file without one gets a header built from its paths. Files TGit withholds as too
 * large come back as stats only.
 */
export function toPatch(files: ReadonlyArray<RawChangedFile>): {
  readonly patch: string;
  readonly truncated: boolean;
  readonly omittedFileStats: ReadonlyArray<PullRequestOmittedFileStat>;
} {
  const parts: string[] = [];
  const omittedFileStats: PullRequestOmittedFileStat[] = [];
  for (const file of files) {
    const diff = file.diff ?? "";
    const path = file.deleted_file ? file.old_path : file.new_path;
    if (diff.trim().length === 0 && (file.is_too_large === true || file.is_collapse === true)) {
      if (path.length > 0) {
        omittedFileStats.push({
          path,
          additions: file.additions ?? 0,
          deletions: file.deletions ?? 0,
        });
      }
      continue;
    }
    if (diff.trim().length === 0 && !file.renamed_file) continue;
    parts.push(diff.startsWith("diff --git ") ? diff : `${fileHeader(file)}${diff}`);
  }
  const patch = parts.map((part) => (part.endsWith("\n") ? part : `${part}\n`)).join("");
  return { patch, truncated: omittedFileStats.length > 0, omittedFileStats };
}

function fileHeader(file: RawChangedFile): string {
  const oldPath = file.new_file ? file.new_path : file.old_path;
  const newPath = file.deleted_file ? file.old_path : file.new_path;
  const lines = [`diff --git ${gitPath(`a/${oldPath}`)} ${gitPath(`b/${newPath}`)}`];
  if (file.new_file) lines.push("new file mode 100644");
  if (file.deleted_file) lines.push("deleted file mode 100644");
  if (file.renamed_file && oldPath !== newPath) {
    lines.push(`rename from ${gitPath(oldPath)}`, `rename to ${gitPath(newPath)}`);
  }
  if ((file.diff ?? "").trim().length > 0) {
    lines.push(
      `--- ${file.new_file ? "/dev/null" : gitPath(`a/${oldPath}`)}`,
      `+++ ${file.deleted_file ? "/dev/null" : gitPath(`b/${newPath}`)}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

export function fileStats(files: ReadonlyArray<RawChangedFile>) {
  return files.map((file) => ({
    path: file.deleted_file ? file.old_path : file.new_path,
    additions: file.additions ?? 0,
    deletions: file.deletions ?? 0,
  }));
}

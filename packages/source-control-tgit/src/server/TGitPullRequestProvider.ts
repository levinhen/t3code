import type { PullRequestCapabilities, PullRequestListState, PullRequestViewerPermissions } from "@t3tools/contracts/pullRequest";
import { resolvePullRequestAuthorFilter } from "@t3tools/contracts/pullRequest";
import { rollupCheckStatuses } from "@t3tools/source-control-core/server/pullRequestChecks";
import {
  PullRequestProviderError,
  type ProviderChangeRequest,
  type ProviderChangeRequestDetail,
  type PullRequestProviderApi,
} from "@t3tools/source-control-core/server/PullRequestProvider";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { definition, isTGitHost, TGIT_HOST } from "../shared/definition.ts";
import * as TGitApi from "./TGitApi.ts";
import {
  fileStats,
  RawChangedFileList,
  RawChanges,
  RawCommit,
  RawCommitStatusList,
  RawMergeRequest,
  RawNote,
  RawMergeRequestList,
  RawReview,
  type RawChangedFile,
  toActor,
  toChangeRequest,
  toChecks,
  toCommit,
  toConversation,
  toPatch,
  toReviewDecision,
  toReviewers,
  toState,
} from "./tgitJson.ts";

const READ_ONLY = "TGit merge requests are read-only in T3 Code.";

const CAPABILITIES: PullRequestCapabilities = {
  diff: true,
  comment: false,
  actions: [],
  mergeMethods: [],
  search: true,
  reactions: false,
  mentions: false,
  referenceSigils: [],
  review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
  reviewers: { request: false, listCandidates: false },
  edit: { changeRequest: false, comment: false },
};

const VIEWER_PERMISSIONS: PullRequestViewerPermissions = {
  actions: [],
  comment: false,
  resolve: false,
  verdicts: [],
  requestReviewers: false,
};

const UNAVAILABLE_REQUIREMENT = {
  missing: `TGit needs a private token from ${TGIT_HOST}. Add it in Settings → Source control & issues.`,
  unauthenticated: `${TGIT_HOST} rejected the configured private token. Check it in Settings → Source control & issues.`,
};

const LIST_PAGE_SIZE = 50;
// TGit refuses pages past 100.
const MAX_PAGE = 100;
const NOTE_PAGES = 5;
const COMMIT_PAGES = 3;
// A merge request's files change only with its commits, so reads key on both ends.
const CHANGES_KEPT = 4;

const LIST_STATES: Record<PullRequestListState, string | undefined> = {
  // `opened` covers reopened merge requests too.
  open: "opened",
  closed: "closed",
  merged: "merged",
  all: undefined,
};

type Target = { readonly repository: string; readonly host: string };

export const make = Effect.gen(function* () {
  const api = yield* TGitApi.TGitApi;
  const changesByCommit = new Map<string, ReadonlyArray<RawChangedFile>>();

  const fail = (operation: string) => (error: TGitApi.TGitApiError) =>
    new PullRequestProviderError({
      provider: definition.kind,
      operation,
      reason: error.reason,
      detail: error.detail,
      cause: error,
    });

  const readOnly = (operation: string) =>
    Effect.fail(
      new PullRequestProviderError({
        provider: definition.kind,
        operation,
        reason: "failed",
        detail: READ_ONLY,
      }),
    );

  const project = (input: Target) => TGitApi.projectPath(input.repository);

  const getMergeRequest = (input: Target & { readonly number: number }) =>
    api.get(
      "getMergeRequest",
      `${project(input)}/merge_request/iid/${input.number}`,
      RawMergeRequest,
    );

  const getFiles = Effect.fn("TGitPullRequestProvider.getFiles")(function* (
    input: Target,
    mergeRequest: RawMergeRequest,
  ) {
    const key = `${input.repository}#${mergeRequest.id}@${mergeRequest.base_commit ?? mergeRequest.target_commit ?? ""}..${mergeRequest.source_commit ?? ""}`;
    const known = mergeRequest.source_commit ? changesByCommit.get(key) : undefined;
    if (known !== undefined) return known;
    const changes = yield* api.get(
      "getChanges",
      `${project(input)}/merge_request/${mergeRequest.id}/changes`,
      RawChanges,
    );
    const files = changes.files ?? [];
    if (mergeRequest.source_commit) {
      changesByCommit.delete(key);
      changesByCommit.set(key, files);
      for (const stale of changesByCommit.keys()) {
        if (changesByCommit.size <= CHANGES_KEPT) break;
        changesByCommit.delete(stale);
      }
    }
    return files;
  });

  const getStatuses = (input: Target, mergeRequest: RawMergeRequest) =>
    mergeRequest.source_commit
      ? api.get(
          "getStatuses",
          `${project(input)}/commits/${encodeURIComponent(mergeRequest.source_commit)}/statuses`,
          RawCommitStatusList,
          { target_branch: mergeRequest.target_branch, per_page: "100" },
        )
      : Effect.succeed([]);

  const readPages = Effect.fn("TGitPullRequestProvider.readPages")(function* <E extends Schema.Top>(
    operation: string,
    path: string,
    row: E,
    pages: number,
    params: TGitApi.TGitParams,
  ) {
    const schema = Schema.Array(row);
    const items: Array<E["Type"]> = [];
    let page: number | null = 1;
    while (page !== null && page <= pages) {
      const result: TGitApi.TGitPage<ReadonlyArray<E["Type"]>> = yield* api.getPage(
        operation,
        path,
        schema,
        { ...params, page: String(page) },
      );
      items.push(...result.items);
      page = result.items.length === 0 ? null : result.nextPage;
    }
    return { items, truncated: page !== null };
  });

  const listChangeRequests: PullRequestProviderApi["listChangeRequests"] = Effect.fn(
    "TGitPullRequestProvider.listChangeRequests",
  )(
    function* (input) {
      const params: Record<string, string> = {
        order_by: "updated_at",
        sort: "desc",
        per_page: String(LIST_PAGE_SIZE),
      };
      const state = LIST_STATES[input.state];
      if (state !== undefined) params.state = state;
      const query = input.query?.trim();
      if (query) params.search = query;
      const author =
        input.filters?.author === undefined
          ? undefined
          : resolvePullRequestAuthorFilter(input.filters.author, input.viewer);
      // TGit filters people by account id; only the viewer's is known without a lookup, and the
      // caller narrows any other author itself.
      if (input.involvement !== "all" || author === input.viewer) {
        const viewer = yield* api.currentUser;
        if (input.involvement === "reviewing") params.reviewer_id = String(viewer.id);
        if (input.involvement === "authored" || author === input.viewer)
          params.author_id = String(viewer.id);
      }
      const labels = (input.filters?.labels ?? []).flatMap((group) =>
        group.length === 1 && group[0] !== undefined && !group[0].includes(",") ? [group[0]] : [],
      );
      if (labels.length > 0) params.labels = labels.join(",");

      const offset = input.cursor?.delivered ?? 0;
      const items: ProviderChangeRequest[] = [];
      let consumed = 0;
      const firstIndex = Math.floor(offset / LIST_PAGE_SIZE) + 1;
      let index = firstIndex;
      let more = true;
      while (more && items.length < input.limit && index <= MAX_PAGE) {
        const result = yield* api.getPage(
          "listMergeRequests",
          `${project(input)}/merge_requests`,
          RawMergeRequestList,
          { ...params, page: String(index) },
        );
        const start = index === firstIndex ? offset % LIST_PAGE_SIZE : 0;
        const rows = result.items.slice(start);
        const taken = rows.slice(0, input.limit - items.length);
        consumed += taken.length;
        items.push(...taken.map((row) => toChangeRequest(row, input)));
        more = taken.length < rows.length || result.nextPage !== null;
        index++;
      }
      return {
        items,
        truncated: more && index <= MAX_PAGE,
        continues: true,
        cursorAdvance: consumed,
      };
    },
    (effect) => Effect.mapError(effect, fail("listChangeRequests")),
  );

  const getChangeRequest: PullRequestProviderApi["getChangeRequest"] = Effect.fn(
    "TGitPullRequestProvider.getChangeRequest",
  )(
    function* (input) {
      const mergeRequest = yield* getMergeRequest(input);
      const [files, review, statuses] = yield* Effect.all(
        [
          getFiles(input, mergeRequest),
          // A merge request without a review yet answers 404; neither read is worth failing over.
          api
            .get(
              "getReview",
              `${project(input)}/merge_request/${mergeRequest.id}/review`,
              RawReview,
            )
            .pipe(Effect.orElseSucceed(() => null)),
          getStatuses(input, mergeRequest).pipe(Effect.orElseSucceed(() => null)),
        ],
        { concurrency: 3 },
      );
      const summary = toChangeRequest(mergeRequest, input);
      const stats = fileStats(files);
      const checks = statuses === null ? null : toChecks(statuses);
      const reviewDecision = toReviewDecision(review?.state) ?? summary.reviewDecision ?? null;
      const detail: ProviderChangeRequestDetail = {
        ...summary,
        additions: stats.reduce((total, file) => total + file.additions, 0),
        deletions: stats.reduce((total, file) => total + file.deletions, 0),
        changedFiles: stats.length,
        body: mergeRequest.description ?? "",
        headSha: mergeRequest.source_commit ?? null,
        mergeCommitSha: mergeRequest.merge_commit_sha ?? null,
        mergedAt: summary.mergedAt ?? null,
        closedAt: summary.closedAt ?? null,
        reviewers: toReviewers(mergeRequest),
        checks: checks ?? [],
        ...(reviewDecision === null ? {} : { reviewDecision }),
        ...(checks === null || checks.length === 0
          ? {}
          : { checksState: rollupCheckStatuses(checks.map((check) => check.status)) }),
        mergeCapabilities: { merge: false, squash: false, rebase: false },
        viewerPermissions: VIEWER_PERMISSIONS,
      };
      return detail;
    },
    (effect) => Effect.mapError(effect, fail("getChangeRequest")),
  );

  const provider: PullRequestProviderApi = {
    kind: definition.kind,
    capabilities: CAPABILITIES,
    unavailableRequirement: UNAVAILABLE_REQUIREMENT,
    servesHost: isTGitHost,
    readsPublicHostWithoutCheckout: false,

    getViewer: () =>
      api.currentUser.pipe(
        Effect.map((user) => user.username),
        Effect.mapError(fail("getViewer")),
      ),

    listChangeRequests,
    getChangeRequest,

    getChangeRequestPreview: (input) =>
      getMergeRequest(input).pipe(
        Effect.map((mergeRequest) => {
          const summary = toChangeRequest(mergeRequest, input);
          return {
            number: summary.number,
            title: summary.title,
            url: summary.url,
            author: summary.author,
            state: summary.state,
            isDraft: summary.isDraft,
            createdAt: summary.createdAt,
            updatedAt: summary.updatedAt,
          };
        }),
        Effect.mapError(fail("getChangeRequestPreview")),
      ),

    getChangeRequestChecks: (input) =>
      getMergeRequest(input).pipe(
        Effect.flatMap((mergeRequest) =>
          getStatuses(input, mergeRequest).pipe(
            Effect.map((statuses) => ({
              state: toState(mergeRequest.state),
              checks: toChecks(statuses),
            })),
          ),
        ),
        Effect.mapError(fail("getChangeRequestChecks")),
      ),

    getChangeRequestActivity: Effect.fn("TGitPullRequestProvider.getChangeRequestActivity")(
      function* (input) {
        const mergeRequest = yield* getMergeRequest(input);
        const [notes, commits] = yield* Effect.all(
          [
            readPages(
              "listNotes",
              `${project(input)}/merge_requests/${mergeRequest.id}/notes`,
              RawNote,
              NOTE_PAGES,
              { per_page: "100" },
            ),
            readPages(
              "listCommits",
              `${project(input)}/merge_request/${mergeRequest.id}/commits`,
              RawCommit,
              COMMIT_PAGES,
              { per_page: "120" },
            ),
          ],
          { concurrency: 2 },
        );
        const url = toChangeRequest(mergeRequest, input).url;
        const conversation = toConversation(notes.items, url);
        return {
          author: toActor(mergeRequest.author),
          reviewers: toReviewers(mergeRequest),
          comments: conversation.comments,
          commentCount:
            conversation.comments.length +
            conversation.overviewThreads.reduce(
              (total, thread) => total + thread.comments.length,
              0,
            ) +
            conversation.reviewThreads.reduce((total, thread) => total + thread.comments.length, 0),
          commentsTruncated: notes.truncated,
          reviewThreadsTruncated: notes.truncated,
          reviewThreads: conversation.reviewThreads,
          overviewThreads: conversation.overviewThreads,
          commits: commits.items
            .map(toCommit)
            .toSorted((left, right) => left.committedDate.localeCompare(right.committedDate)),
        };
      },
      (effect) => Effect.mapError(effect, fail("getChangeRequestActivity")),
    ),

    getViewerPermissions: () => Effect.succeed(VIEWER_PERMISSIONS),

    // TGit sends a merge request's whole diff at once.
    getDiff: Effect.fn("TGitPullRequestProvider.getDiff")(
      function* (input) {
        const files =
          input.commit === undefined
            ? yield* getMergeRequest(input).pipe(
                Effect.flatMap((mergeRequest) => getFiles(input, mergeRequest)),
              )
            : yield* api.get(
                "getCommitDiff",
                `${project(input)}/repository/commits/${encodeURIComponent(input.commit)}/diff`,
                RawChangedFileList,
              );
        const path = input.path;
        const chosen =
          path === undefined
            ? files
            : files.filter((file) => file.new_path === path || file.old_path === path);
        return { ...toPatch(chosen), nextCursor: null };
      },
      (effect) => Effect.mapError(effect, fail("getDiff")),
    ),

    getFileStats: (input) =>
      getMergeRequest(input).pipe(
        Effect.flatMap((mergeRequest) => getFiles(input, mergeRequest)),
        Effect.map((files) => ({ files: fileStats(files), truncated: false })),
        Effect.mapError(fail("getFileStats")),
      ),

    runAction: () => readOnly("runAction"),
    comment: () => readOnly("comment"),
    submitReview: () => readOnly("submitReview"),
    listReviewerCandidates: () => readOnly("listReviewerCandidates"),
    setReviewerRequest: () => readOnly("setReviewerRequest"),
    replyToThread: () => readOnly("replyToThread"),
    setReaction: () => readOnly("setReaction"),
    setThreadResolution: () => readOnly("setThreadResolution"),
  };

  return provider;
});

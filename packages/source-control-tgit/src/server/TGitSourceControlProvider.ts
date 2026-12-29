import { SourceControlProviderError, type ChangeRequest, type ChangeRequestState } from "@t3tools/contracts/sourceControl";
import type { SourceControlApiDiscoverySpec } from "@t3tools/source-control-core/server/discovery";
import * as SourceControlHost from "@t3tools/source-control-core/server/SourceControlHost";
import * as SourceControlProvider from "@t3tools/source-control-core/server/SourceControlProvider";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

import { definition, isTGitHost, TGIT_HOST } from "../shared/definition.ts";
import * as TGitApi from "./TGitApi.ts";
import { RawMergeRequest, RawMergeRequestList, toState } from "./tgitJson.ts";

const LIST_STATES: Record<ChangeRequestState | "all", string | undefined> = {
  open: "opened",
  closed: "closed",
  merged: "merged",
  all: undefined,
};

const isProviderError = Schema.is(SourceControlProviderError);

const RawProject = Schema.Struct({ default_branch: Schema.optional(Schema.NullOr(Schema.String)) });

/** `group/project` of a git.woa.com remote, or null for any other host. */
function tgitRepositoryFromRemoteUrl(remoteUrl: string): string | null {
  const trimmed = remoteUrl.trim();
  const host = /^[a-z][a-z0-9+.-]*:\/\//iu.test(trimmed)
    ? (URL.parse(trimmed)?.hostname ?? "")
    : (/^(?:[^@/:\s]+@)?([^:/\s]+):/u.exec(trimmed)?.[1] ?? "");
  return isTGitHost(host) ? SourceControlProvider.repositoryPathFromRemoteUrl(trimmed) : null;
}

export const make = Effect.gen(function* () {
  const api = yield* TGitApi.TGitApi;
  const host = yield* SourceControlHost.SourceControlHost;
  const fileSystem = yield* FileSystem.FileSystem;

  const error = (operation: string, cwd: string, detail: string, cause?: unknown) =>
    new SourceControlProviderError({
      provider: definition.kind,
      operation,
      cwd,
      detail,
      ...(cause === undefined ? {} : { cause }),
    });

  const resolveRemote = Effect.fn("TGitSourceControlProvider.resolveRemote")(function* (
    operation: string,
    input: {
      readonly cwd: string;
      readonly context?: SourceControlProvider.SourceControlProviderContext;
    },
  ) {
    const remote =
      input.context ??
      (yield* host.git.resolvePrimaryRemoteName(input.cwd).pipe(
        Effect.flatMap((remoteName) =>
          host.git
            .readConfigValue(input.cwd, `remote.${remoteName}.url`)
            .pipe(Effect.map((remoteUrl) => ({ remoteName, remoteUrl }))),
        ),
        Effect.mapError((cause) =>
          error(operation, input.cwd, "Could not read the git remote.", cause),
        ),
      ));
    const repository = remote.remoteUrl ? tgitRepositoryFromRemoteUrl(remote.remoteUrl) : null;
    if (repository === null)
      return yield* error(operation, input.cwd, `No ${TGIT_HOST} remote was found.`);
    return { remoteName: remote.remoteName, repository };
  });

  const resolveRepository = (operation: string, input: Parameters<typeof resolveRemote>[1]) =>
    resolveRemote(operation, input).pipe(Effect.map((remote) => remote.repository));

  const toContract = (raw: RawMergeRequest, repository: string): ChangeRequest => ({
    provider: definition.kind,
    number: raw.iid,
    title: raw.title.trim() || `!${raw.iid}`,
    url: `https://${TGIT_HOST}/${repository}/merge_requests/${raw.iid}`,
    baseRefName: raw.target_branch,
    headRefName: raw.source_branch,
    ...(raw.source_commit ? { headSha: raw.source_commit } : {}),
    state: toState(raw.state),
    ...(raw.work_in_progress === true ? { isDraft: true } : {}),
    updatedAt: DateTime.make(
      (raw.updated_at ?? raw.created_at).replace(/([+-]\d{2})(\d{2})$/u, "$1:$2"),
    ),
    ...(raw.source_project_id != null && raw.target_project_id != null
      ? { isCrossRepository: raw.source_project_id !== raw.target_project_id }
      : {}),
  });

  const readMergeRequest = Effect.fn("TGitSourceControlProvider.readMergeRequest")(function* (
    operation: string,
    input: Parameters<typeof resolveRemote>[1] & { readonly reference: string },
  ) {
    const reference = input.reference.trim();
    const url = URL.parse(reference);
    const link = url === null ? null : definition.parseChangeRequestUrl(url);
    const number = link?.number ?? Number(/^!?(\d+)$/u.exec(reference)?.[1] ?? Number.NaN);
    if (!Number.isSafeInteger(number) || number < 1)
      return yield* error(
        operation,
        input.cwd,
        `Not a TGit merge request: ${SourceControlProvider.transportSafeSourceControlErrorValue(reference)}.`,
      );
    const repository = link?.repository ?? (yield* resolveRepository(operation, input));
    const raw = yield* api
      .get(
        "getMergeRequest",
        `${TGitApi.projectPath(repository)}/merge_request/iid/${number}`,
        RawMergeRequest,
      )
      .pipe(
        Effect.mapError((cause) =>
          error(operation, input.cwd, `Failed to get merge request: ${cause.detail}`, cause),
        ),
      );
    return toContract(raw, repository);
  });

  return SourceControlProvider.SourceControlProvider.of({
    kind: definition.kind,
    listChangeRequests: Effect.fn("TGitSourceControlProvider.listChangeRequests")(
      function* (input) {
        const repository = yield* resolveRepository("listChangeRequests", input);
        const params: Record<string, string> = {
          source_branch: SourceControlProvider.sourceBranch(input),
          order_by: "updated_at",
          sort: "desc",
          per_page: String(Math.max(1, Math.min(input.limit ?? 20, 100))),
        };
        const state = LIST_STATES[input.state];
        if (state !== undefined) params.state = state;
        const rows = yield* api
          .get(
            "listMergeRequests",
            `${TGitApi.projectPath(repository)}/merge_requests`,
            RawMergeRequestList,
            params,
          )
          .pipe(
            Effect.mapError((cause) =>
              error(
                "listChangeRequests",
                input.cwd,
                `Failed to list merge requests: ${cause.detail}`,
                cause,
              ),
            ),
          );
        return rows.map((row) => toContract(row, repository));
      },
    ),
    getChangeRequest: Effect.fn("TGitSourceControlProvider.getChangeRequest")(function (input) {
      return readMergeRequest("getChangeRequest", input);
    }),
    createChangeRequest: Effect.fn("TGitSourceControlProvider.createChangeRequest")(
      function* (input) {
        const repository = yield* resolveRepository("createChangeRequest", input);
        const targetRepository = input.target?.repository;
        if (
          SourceControlProvider.sourceControlRefFromInput(input) !== undefined ||
          (targetRepository !== undefined &&
            targetRepository.toLowerCase() !== repository.toLowerCase())
        )
          return yield* error(
            "createChangeRequest",
            input.cwd,
            `T3 Code opens TGit merge requests only within one repository; open this one on ${TGIT_HOST}.`,
          );
        const description = yield* fileSystem
          .readFileString(input.bodyFile)
          .pipe(
            Effect.mapError((cause) =>
              error(
                "createChangeRequest",
                input.cwd,
                "Could not read the merge request description.",
                cause,
              ),
            ),
          );
        // The reply goes unread: the caller looks the new merge request up by its branch.
        yield* api
          .post(
            "createMergeRequest",
            `${TGitApi.projectPath(repository)}/merge_requests`,
            Schema.Unknown,
            {
              source_branch: SourceControlProvider.sourceBranch(input),
              target_branch: input.target?.refName ?? input.baseRefName,
              title: input.title,
              description,
            },
          )
          .pipe(
            Effect.mapError((cause) =>
              error(
                "createChangeRequest",
                input.cwd,
                `Failed to create merge request: ${cause.detail}`,
                cause,
              ),
            ),
          );
      },
    ),
    getRepositoryCloneUrls: Effect.fn("TGitSourceControlProvider.getRepositoryCloneUrls")(
      function* (input) {
        const repository = input.repository.trim().replace(/^\/+|\/+$|\.git$/gu, "");
        if (!/^[^/\s]+(?:\/[^/\s]+)+$/u.test(repository))
          return yield* error(
            "getRepositoryCloneUrls",
            input.cwd,
            "A TGit repository is named group/project.",
          );
        return {
          nameWithOwner: repository,
          url: `https://${TGIT_HOST}/${repository}.git`,
          sshUrl: `git@${TGIT_HOST}:${repository}.git`,
        };
      },
    ),
    createRepository: Effect.fn("TGitSourceControlProvider.createRepository")(function (input) {
      return Effect.fail(
        error(
          "createRepository",
          input.cwd,
          `T3 Code cannot create TGit repositories; create it on ${TGIT_HOST}.`,
        ),
      );
    }),
    getDefaultBranch: Effect.fn("TGitSourceControlProvider.getDefaultBranch")(function* (input) {
      const repository = yield* resolveRepository("getDefaultBranch", input);
      const project = yield* api
        .get("getProject", TGitApi.projectPath(repository), RawProject)
        .pipe(
          Effect.mapError((cause) =>
            error(
              "getDefaultBranch",
              input.cwd,
              `Failed to get default branch: ${cause.detail}`,
              cause,
            ),
          ),
        );
      return project.default_branch?.trim() || null;
    }),
    // 工蜂 publishes no merge request refs, so a checkout fetches the source branch itself.
    checkoutChangeRequest: Effect.fn("TGitSourceControlProvider.checkoutChangeRequest")(
      function* (input) {
        const remote = yield* resolveRemote("checkoutChangeRequest", input);
        const mergeRequest = yield* readMergeRequest("checkoutChangeRequest", input);
        const sameRepository = mergeRequest.url
          .toLowerCase()
          .startsWith(`https://${TGIT_HOST}/${remote.repository}/merge_requests/`.toLowerCase());
        if (!sameRepository || mergeRequest.isCrossRepository === true)
          return yield* error(
            "checkoutChangeRequest",
            input.cwd,
            `!${mergeRequest.number} comes from another repository; check it out from ${TGIT_HOST}.`,
          );
        const branch = {
          cwd: input.cwd,
          remoteName: remote.remoteName,
          remoteBranch: mergeRequest.headRefName,
        };
        const localExists = (yield* host.git.listLocalBranchNames(input.cwd)).includes(
          branch.remoteBranch,
        );
        yield* input.force === true || !localExists
          ? host.git.fetchRemoteBranch({ ...branch, localBranch: branch.remoteBranch })
          : host.git.fetchRemoteTrackingBranch(branch);
        yield* host.git.setBranchUpstream({ ...branch, branch: branch.remoteBranch });
        yield* Effect.scoped(host.git.switchRef({ cwd: input.cwd, refName: branch.remoteBranch }));
      },
      (effect, input) =>
        effect.pipe(
          Effect.mapError((cause) =>
            isProviderError(cause)
              ? cause
              : error(
                  "checkoutChangeRequest",
                  input.cwd,
                  "Failed to check out merge request.",
                  cause,
                ),
          ),
        ),
    ),
  });
});

export const makeDiscovery = Effect.gen(function* () {
  const api = yield* TGitApi.TGitApi;
  return {
    type: "api",
    kind: definition.kind,
    label: "TGit",
    installHint: "Add a TGit private token in Settings → Source control & issues.",
    probeAuth: api.probeAuth,
  } satisfies SourceControlApiDiscoverySpec;
});

import { makeProviderSettingsSchema } from "@t3tools/contracts/settings";
import { SettingsSecretValue } from "@t3tools/contracts/settingsSecretValue";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import {
  buildCommitUrl,
  changeRequestUrlBelow,
  defineSourceControl,
  isChangeRequestInProjectRepository,
  isChangeRequestOnProjectHost,
  parseChangeRequestPath,
  parseCommitPath,
  projectChangeRequestHost,
  repositoryUrlFromPagePath,
} from "@t3tools/source-control-core/shared/definition";
import { parseUrl } from "@t3tools/shared/url";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/** Tencent's internal TGit (工蜂). Its API is GitLab's v3 dialect, which `glab` cannot speak. */
export const TGIT_HOST = "git.woa.com";

const KIND = SourceControlProviderKind.make("tgit");

// Projects nest in groups. TGit builds its links without GitLab's `/-/` segment, but links that
// carry one still name the same project.
const CHANGE_REQUEST_PATH = /^\/([^/]+(?:\/[^/]+)+?)(?:\/-)?\/merge_requests\/(\d+)(?:\/|$)/u;
const COMMIT_PATH = /^\/([^/]+(?:\/[^/]+)+?)(?:\/-)?\/commit\/([0-9a-f]+)\/?$/iu;
const REPOSITORY_PAGE_PATH =
  /^\/([^/]+(?:\/[^/]+)+?)(?:\/-)?\/(?:tree|blob|merge_requests|commits?)(?:\/|$)/u;

export const isTGitHost = (hostname: string) => hostname.trim().toLowerCase() === TGIT_HOST;

export const settings = makeProviderSettingsSchema({
  token: SettingsSecretValue.pipe(
    Schema.withDecodingDefault(Effect.succeed("")),
    Schema.annotateKey({
      title: "Private token",
      description: `From ${TGIT_HOST}/profile/account. T3 Code uses it to read merge requests and open new ones.`,
      providerSettingsForm: { control: "password" },
    }),
  ),
});

function parseChangeRequestUrl(url: URL) {
  return isTGitHost(url.hostname) ? parseChangeRequestPath(url, CHANGE_REQUEST_PATH) : null;
}

export const definition = defineSourceControl({
  kind: KIND,
  label: "TGit",
  pickerLabel: "TGit (工蜂)",
  icon: null,
  searchKeywords: ["工蜂", "gongfeng", "tgit", "woa"],
  changeRequest: {
    shortLabel: "MR",
    shortLabelWithArticle: "an MR",
    singular: "merge request",
    plural: "merge requests",
  },
  repositoryPathHint: "group/project",
  publicHost: null,
  publishDescription: TGIT_HOST,
  publishHost: () => TGIT_HOST,
  newRepositoryOwner: () => null,
  defaultCloneTransport: "ssh",
  changeRequestUrl: ({ host, repository, number, webUrl }) =>
    !Number.isSafeInteger(number) || number < 1
      ? null
      : webUrl
        ? changeRequestUrlBelow(webUrl, `merge_requests/${number}`)
        : `https://${host}/${repository}/merge_requests/${number}`,
  parseChangeRequestUrl,
  commitUrl: (input) => buildCommitUrl(input, "commit"),
  parseCommitUrl: (url) => (isTGitHost(url.hostname) ? parseCommitPath(url, COMMIT_PATH) : null),
  repositoryUrlFromPage: (url) =>
    isTGitHost(url.hostname) ? repositoryUrlFromPagePath(url, REPOSITORY_PAGE_PATH) : null,
  changeRequestUrlFromReferenceAutolink: () => null,
  // Read-only: nothing on a merge request can be changed from T3 Code.
  changeRequestActions: new Set(),
  checkoutCommand: () => null,
  authorProfileUrl: ({ login }) => `https://${TGIT_HOST}/u/${encodeURIComponent(login)}`,
  reviewSummaryRequired: () => false,
  checkoutCommandArgument: () => null,
  isChangeRequestReference: (reference) => {
    const url = parseUrl(reference);
    return url !== null && parseChangeRequestUrl(url) !== null;
  },
  checkoutChangeRequestHost: () => null,
  recognizeRemote: ({ hostname }) =>
    isTGitHost(hostname) ? { kind: KIND, name: "TGit", baseUrl: `https://${TGIT_HOST}` } : null,
  isChangeRequestInRepository: (identity, link) =>
    isChangeRequestInProjectRepository(projectChangeRequestHost(identity, KIND), identity, link),
  canReadChangeRequestOnHost: (identity, link) =>
    isChangeRequestOnProjectHost(projectChangeRequestHost(identity, KIND), identity, link),
  settings,
});

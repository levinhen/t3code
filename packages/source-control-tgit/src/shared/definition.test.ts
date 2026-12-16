import { describe, expect, it } from "vite-plus/test";

import { definition } from "./definition.ts";

const parse = (url: string) => definition.parseChangeRequestUrl(new URL(url));

describe("TGit change request URLs", () => {
  it("reads merge requests in nested groups on git.woa.com", () => {
    expect(parse("https://git.woa.com/group/sub/project/merge_requests/42/diff")).toEqual({
      host: "git.woa.com",
      repository: "group/sub/project",
      number: 42,
      repositoryUrl: "https://git.woa.com/group/sub/project",
    });
    expect(
      definition.isChangeRequestReference("https://git.woa.com/group/project/merge_requests/7"),
    ).toBe(true);
  });

  it("keeps GitLab's /-/ segment out of the project path", () => {
    expect(parse("https://git.woa.com/group/project/-/merge_requests/67621")).toEqual({
      host: "git.woa.com",
      repository: "group/project",
      number: 67621,
      repositoryUrl: "https://git.woa.com/group/project",
    });
    expect(
      definition.parseCommitUrl?.(
        new URL(`https://git.woa.com/group/sub/project/-/commit/${"b".repeat(40)}`),
      ),
    ).toMatchObject({ repository: "group/sub/project" });
    expect(
      definition.repositoryUrlFromPage?.(new URL("https://git.woa.com/group/project/-/tree/main")),
    ).toBe("https://git.woa.com/group/project");
  });

  it("leaves other hosts and pages alone", () => {
    expect(parse("https://gitlab.example.test/group/project/merge_requests/7")).toBeNull();
    expect(parse("https://git.woa.com/group/project/tree/main")).toBeNull();
    expect(definition.isChangeRequestReference("!7")).toBe(false);
  });

  it("builds merge request URLs without GitLab's /-/ segment", () => {
    expect(
      definition.changeRequestUrl({ host: "git.woa.com", repository: "group/project", number: 3 }),
    ).toBe("https://git.woa.com/group/project/merge_requests/3");
  });
});

describe("TGit remotes", () => {
  const remote = (host: string) => ({
    remoteUrl: `git@${host}:group/project.git`,
    host,
    hostname: host,
  });

  it("claims git.woa.com only", () => {
    expect(definition.recognizeRemote(remote("git.woa.com"))?.kind).toBe("tgit");
    expect(definition.recognizeRemote(remote("gitlab.com"))).toBeNull();
  });

  it("reads commits and repository pages", () => {
    expect(
      definition.parseCommitUrl?.(
        new URL(`https://git.woa.com/group/project/commit/${"a".repeat(40)}`),
      ),
    ).toMatchObject({ repository: "group/project", sha: "a".repeat(40) });
    expect(
      definition.repositoryUrlFromPage?.(
        new URL("https://git.woa.com/group/sub/project/blob/main/a.ts"),
      ),
    ).toBe("https://git.woa.com/group/sub/project");
  });
});

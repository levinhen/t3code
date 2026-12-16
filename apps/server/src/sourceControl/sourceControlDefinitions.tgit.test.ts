import { expect, it } from "@effect/vitest";

import { sourceControlDefinitions } from "./sourceControlDefinitions.ts";

it("reads git.woa.com merge requests as TGit, not GitLab", () => {
  const parsed = sourceControlDefinitions.parseChangeRequestUrl(
    "https://git.woa.com/group/sub/project/merge_requests/12/diff",
  );
  expect(parsed?.definition.kind).toBe("tgit");
  expect(parsed?.link).toMatchObject({
    host: "git.woa.com",
    repository: "group/sub/project",
    number: 12,
  });
  expect(
    sourceControlDefinitions.parseChangeRequestUrl("https://gitlab.com/o/r/-/merge_requests/7")
      ?.definition.kind,
  ).toBe("gitlab");
});

it.each(["git@git.woa.com:group/sub/project.git", "https://git.woa.com/group/project.git"])(
  "recognizes %s as a TGit remote",
  (remoteUrl) => {
    expect(sourceControlDefinitions.recognizeRemote(remoteUrl)?.kind).toBe("tgit");
  },
);

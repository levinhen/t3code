import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  RawChangedFileList,
  RawCommitStatusList,
  RawMergeRequest,
  RawNote,
  tgitTime,
  toChangeRequest,
  toChecks,
  toConversation,
  toPatch,
  toReviewers,
} from "./tgitJson.ts";

const decodeMergeRequest = Schema.decodeUnknownSync(RawMergeRequest);
const decodeNotes = Schema.decodeUnknownSync(Schema.Array(RawNote));
const decodeFiles = Schema.decodeUnknownSync(RawChangedFileList);
const decodeStatuses = Schema.decodeUnknownSync(RawCommitStatusList);

const target = { host: "git.woa.com", repository: "group/project" };
const user = (username: string) => ({
  id: username.length,
  username,
  name: username.toUpperCase(),
  avatar_url: "git.woa.com/uploads/avatar.png",
});

const listRow = {
  id: 9001,
  iid: 12,
  title: " Add search ",
  description: null,
  state: "reopened",
  source_branch: "feature/search",
  target_branch: "master",
  created_at: "2026-12-08T04:57:45+0000",
  updated_at: "2026-12-09T06:00:00+0800",
  resolved_at: null,
  merge_status: "cannot_be_merged",
  commit_check_state: "error",
  work_in_progress: true,
  labels: ["ui", " "],
  author: user("alice"),
  necessary_reviewers: [
    { ...user("bob"), type: "necessary", state: "active", review_state: "approving" },
    { ...user("carol"), type: "necessary", state: "active", review_state: "change_required" },
  ],
  suggestion_reviewers: null,
};

describe("TGit merge requests", () => {
  it("writes TGit's offsets as UTC", () => {
    expect(tgitTime("2026-12-09T06:00:00+0800")).toBe("2026-12-08T22:00:00.000Z");
  });

  it("maps a listed merge request", () => {
    expect(toChangeRequest(decodeMergeRequest(listRow), target)).toEqual({
      number: 12,
      title: "Add search",
      url: "https://git.woa.com/group/project/merge_requests/12",
      author: {
        login: "alice",
        name: "ALICE",
        avatarUrl: "https://git.woa.com/uploads/avatar.png",
      },
      headBranch: "feature/search",
      baseBranch: "master",
      state: "open",
      isDraft: true,
      mergeability: "conflicting",
      additions: 0,
      deletions: 0,
      createdAt: "2026-12-08T04:57:45.000Z",
      updatedAt: "2026-12-08T22:00:00.000Z",
      mergedAt: null,
      closedAt: null,
      reviewRequestLogins: ["bob"],
      labels: [{ name: "ui", color: null }],
      reviewDecision: "changes-requested",
      checksState: "failing",
    });
  });

  it("reads reviewers the single read nests under `user`", () => {
    const raw = decodeMergeRequest({
      ...listRow,
      state: "merged",
      resolved_at: "2026-12-10T00:00:00+0000",
      necessary_reviewers: [
        { id: 1, type: "necessary", state: "approved", user: user("bob") },
        { id: 2, type: "necessary", state: "approving", user: user("dave") },
      ],
      suggestion_reviewers: [{ id: 3, type: "suggestion", state: "approved", user: user("bob") }],
    });
    expect(toReviewers(raw).map((actor) => actor.login)).toEqual(["bob", "dave"]);
    const summary = toChangeRequest(raw, target);
    expect(summary.reviewRequestLogins).toEqual(["dave"]);
    expect(summary.state).toBe("merged");
    expect(summary.mergedAt).toBe("2026-12-10T00:00:00.000Z");
    expect(summary.mergeability).toBe("unknown");
  });
});

describe("TGit notes", () => {
  const note = (fields: Record<string, unknown>) => ({
    author: user("bob"),
    body: "text",
    created_at: "2026-12-08T04:00:00+0000",
    system: false,
    resolve_state: 0,
    ...fields,
  });

  it("threads replies and places inline notes at their current line", () => {
    const conversation = toConversation(
      decodeNotes([
        note({ id: 1, body: "Added 1 commit", system: true }),
        note({
          id: 2,
          file_path: "src/a.ts",
          resolve_state: 1,
          note_position: {
            origin_position: { right_line_num: 10, new_path: "src/a.ts" },
            latest_position: { right_line_num: 14, new_path: "src/a.ts" },
          },
        }),
        note({ id: 3, parent_id: 2, created_at: "2026-12-08T05:00:00+0000" }),
        note({
          id: 4,
          file_path: "src/b.ts",
          resolve_state: 2,
          note_position: { origin_position: { left_line_num: 7, right_line_num: null } },
        }),
        note({ id: 5 }),
        note({ id: 6 }),
        note({ id: 7, parent_id: 6 }),
      ]),
      "https://git.woa.com/group/project/merge_requests/12",
    );
    expect(conversation.reviewThreads).toMatchObject([
      { id: "2", path: "src/a.ts", line: 14, side: "right", isOutdated: false, isResolved: false },
      { id: "4", path: "src/b.ts", line: 7, side: "left", isOutdated: true, isResolved: true },
    ]);
    expect(conversation.reviewThreads[0]?.comments.map((comment) => comment.id)).toEqual([
      "2",
      "3",
    ]);
    expect(conversation.overviewThreads.map((thread) => thread.id)).toEqual(["6"]);
    expect(conversation.comments).toMatchObject([
      { id: "5", url: "https://git.woa.com/group/project/merge_requests/12#note_5" },
    ]);
  });
});

describe("TGit diffs and checks", () => {
  it("joins file diffs and withholds files TGit collapsed", () => {
    const result = toPatch(
      decodeFiles([
        {
          old_path: "/dev/null",
          new_path: "new.ts",
          new_file: true,
          diff: "diff --git a/new.ts b/new.ts\nnew file mode 100644\n@@ -0,0 +1 @@\n+x",
          additions: 1,
          deletions: 0,
        },
        { old_path: "old name.ts", new_path: "old name.ts", diff: "@@ -1 +1 @@\n-a\n+b\n" },
        {
          old_path: "big.json",
          new_path: "big.json",
          diff: "",
          is_too_large: true,
          additions: 900,
          deletions: 3,
        },
      ]),
    );
    expect(result.patch).toBe(
      [
        "diff --git a/new.ts b/new.ts",
        "new file mode 100644",
        "@@ -0,0 +1 @@",
        "+x",
        'diff --git "a/old name.ts" "b/old name.ts"',
        '--- "a/old name.ts"',
        '+++ "b/old name.ts"',
        "@@ -1 +1 @@",
        "-a",
        "+b",
        "",
      ].join("\n"),
    );
    expect(result.truncated).toBe(true);
    expect(result.omittedFileStats).toEqual([{ path: "big.json", additions: 900, deletions: 3 }]);
  });

  it("keeps the newest status per check", () => {
    expect(
      toChecks(
        decodeStatuses([
          { id: 3, state: "failure", context: "lint", block: true, target_url: "https://ci/3" },
          { id: 2, state: "success", context: "lint" },
          { id: 1, state: "pending", context: "build", description: " running " },
        ]),
      ),
    ).toEqual([
      { name: "lint", status: "failure", description: null, url: "https://ci/3", required: true },
      { name: "build", status: "pending", description: "running", url: null },
    ]);
  });
});

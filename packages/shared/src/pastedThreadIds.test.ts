import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { threadLinkContextReferences } from "./composerContextReferences.ts";
import { findThreadById, linkPastedThreadIds } from "./pastedThreadIds.ts";

const env = EnvironmentId.make("env-1");
const shells = [
  { id: "70cd9f99-471f-4fe5-95c5-b26f5bf3b9c0", environmentId: env, title: "Memory" },
  {
    id: "import:claudeAgent:c5ad0a81-d806-47c6-ae8b-08aca12c4b49",
    environmentId: env,
    title: "Imported",
  },
];
const find = (id: string) => {
  const shell = findThreadById(shells, id);
  return shell ? { environmentId: env, threadId: ThreadId.make(shell.id) } : undefined;
};

describe("linkPastedThreadIds", () => {
  it("links a known thread id even when it touches CJK text", () => {
    expect(linkPastedThreadIds("见会话70cd9f99-471f-4fe5-95c5-b26f5bf3b9c0。", find)).toBe(
      "见会话<t3-thread://v2/env-1/70cd9f99-471f-4fe5-95c5-b26f5bf3b9c0>。",
    );
  });

  it("finds an imported thread by its bare session id", () => {
    expect(linkPastedThreadIds("c5ad0a81-d806-47c6-ae8b-08aca12c4b49 看一下", find)).toBe(
      "<t3-thread://v2/env-1/import:claudeAgent:c5ad0a81-d806-47c6-ae8b-08aca12c4b49> 看一下",
    );
  });

  it("leaves unknown ids, paths, URLs and code alone", () => {
    const text = [
      "11111111-2222-4333-8444-555555555555",
      "/tmp/70cd9f99-471f-4fe5-95c5-b26f5bf3b9c0/log",
      "https://x.test/?id=70cd9f99-471f-4fe5-95c5-b26f5bf3b9c0",
      "`70cd9f99-471f-4fe5-95c5-b26f5bf3b9c0`",
    ].join("\n");
    expect(linkPastedThreadIds(text, find)).toBe(text);
  });

  it("becomes a thread chip through the existing paste conversion", () => {
    const linked = linkPastedThreadIds("look at 70cd9f99-471f-4fe5-95c5-b26f5bf3b9c0", find);
    const chips = threadLinkContextReferences(
      linked,
      [],
      (ref) => shells.find((shell) => shell.id === ref.threadId)?.title,
    );
    expect(chips.records).toHaveLength(1);
    expect(chips.records[0]).toMatchObject({ kind: "thread", title: "Memory" });
    expect(chips.text).toMatch(/^look at \[Memory\]\(t3-context:\/\/v1\/thread\//);
  });
});

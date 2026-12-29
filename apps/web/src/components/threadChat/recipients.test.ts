import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import {
  caretAfterEdit,
  draftRecipients,
  memberNames,
  promptTo,
  toggleRecipient,
  typedMentionEdit,
} from "./recipients";
import { HOST_MEMBER, type ThreadMember, type ThreadMembers } from "./threadChat.logic";

const member = (instanceId: string, model: string, thread?: string): ThreadMember => ({
  key: thread === undefined ? HOST_MEMBER : `${instanceId}/${model}`,
  instanceId: ProviderInstanceId.make(instanceId),
  model,
  threadIds: thread === undefined ? [] : [ThreadId.make(thread)],
  currentThreadId: thread === undefined ? null : ThreadId.make(thread),
});
const opus = member("claude", "opus");
const neon = member("agy", "neon", "neon-thread");
const sol = member("codex", "gpt-6.2-sol", "sol-thread");
const luna = member("codex", "gpt-6.2-luna", "luna-thread");
const members: ThreadMembers = {
  list: [opus, neon, sol, luna],
  keyByThread: new Map([neon, sol, luna].map((each) => [each.threadIds[0]!, each.key])),
};
const names = memberNames([
  { member: neon, name: "Neon 4 Pro" },
  { member: sol, name: "GPT-6.2 Sol" },
  { member: luna, name: "GPT-6.2 Luna" },
]);

describe("typedMentionEdit", () => {
  const NEON = "model:agy/neon";
  const SOL = "model:codex/gpt-6.2-sol";

  /** Types the text one character at a time, as the editor sees it. */
  function type(text: string): string {
    let draft = "";
    let caret = 0;
    for (const char of text) {
      draft = draft.slice(0, caret) + char + draft.slice(caret);
      caret += char.length;
      const { end } = draftRecipients(draft, members, new Map());
      const edit = typedMentionEdit(draft, caret, names, end);
      if (edit === null) continue;
      draft = draft.slice(0, edit.start) + edit.replacement + draft.slice(edit.end);
      caret = caretAfterEdit(caret, edit);
    }
    return draft;
  }

  it.each([
    ["@neon 看看", `${NEON} 看看`],
    ["@Neon看看", `${NEON} 看看`],
    ["＠Neon，看看", `${NEON} 看看`],
    ["@neon 4 pro check it", `${NEON} check it`],
    ["@neon and @sol check it", `${NEON} ${SOL} check it`],
    ["@neon、@sol 看看", `${NEON} ${SOL} 看看`],
    ["@new neon check it", `new-${NEON} check it`],
    ["@新的 neon 看看", `new-${NEON} 看看`],
    ["@新neon 看看", `new-${NEON} 看看`],
    ["ask @neon about it", `ask ${NEON} about it`],
    // Shared by two models, so it names neither.
    ["@gpt-6.2 check it", "@gpt-6.2 check it"],
    ["@neon.md is stale", "@neon.md is stale"],
    ["@neon-docs/a.md is stale", "@neon-docs/a.md is stale"],
    ["mail me@neon now", "mail me@neon now"],
    ["`@neon ` stays", "`@neon ` stays"],
    ["@opus check it", "@opus check it"],
  ])("turns %j into %j", (typed, expected) => {
    expect(type(typed)).toBe(expected);
  });
});

describe("draftRecipients", () => {
  const keys = (prompt: string, chips = new Map<string, ThreadId>()) => {
    const { named, mentioned, body } = draftRecipients(prompt, members, chips);
    const key = (each: (typeof named)[number]) => `${each.fresh ? "new " : ""}${each.key}`;
    return { named: named.map(key), mentioned: mentioned.map(key), body };
  };

  it("sends to the names that open the draft and only mentions later ones", () => {
    expect(keys("model:agy/neon new-model:codex/gpt-6.2-sol compare model:claude/opus")).toEqual({
      named: ["agy/neon", "new codex/gpt-6.2-sol"],
      mentioned: [HOST_MEMBER],
      body: "compare model:claude/opus",
    });
    expect(keys("compare model:agy/neon")).toEqual({
      named: [],
      mentioned: ["agy/neon"],
      body: "compare model:agy/neon",
    });
  });

  it("reads a member's thread chip as that member", () => {
    const chip = "[Neon](t3-context://v1/thread/chip-1)";
    expect(keys(`${chip} go on`, new Map([["chip-1", ThreadId.make("neon-thread")]]))).toEqual({
      named: ["agy/neon"],
      mentioned: [],
      body: "go on",
    });
    expect(keys(`${chip} go on`, new Map([["chip-1", ThreadId.make("elsewhere")]])).named).toEqual(
      [],
    );
  });

  it("asks each model once when the picker switches between it and a new one", () => {
    const { named, body } = draftRecipients("model:agy/neon check it", members, new Map());
    const fresh = { ...named[0]!, fresh: true, source: "new-model:agy/neon" };
    const swapped = toggleRecipient(named, fresh);
    expect(promptTo(swapped, body)).toBe("new-model:agy/neon check it");
    expect(promptTo(toggleRecipient(swapped, fresh), body)).toBe("check it");
  });
});

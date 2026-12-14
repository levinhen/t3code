import { describe, expect, it, vi } from "vite-plus/test";

import {
  collectComposerModelMentions,
  formatComposerModelMention,
  leadingComposerModelMentions,
  rankComposerModelMentions,
} from "./composerModelMentions.ts";
import { leadingComposerAddressees } from "@t3tools/shared/composerModelMentions";

const models = [
  { id: "traex:gpt", name: "GPT-6.1", driverKind: "codex", providerDisplayName: "Traex" },
  {
    id: "opencode:traex-gpt",
    name: "GPT-6.1",
    subProvider: "Traex",
    driverKind: "opencode",
    providerDisplayName: "OpenCode",
  },
  {
    id: "opencode:opus",
    name: "Claude Opus 5.5",
    subProvider: "Anthropic",
    driverKind: "opencode",
    providerDisplayName: "OpenCode",
  },
  {
    id: "claude:opus",
    name: "Claude Opus 5.5",
    driverKind: "claudeAgent",
    providerDisplayName: "Claude",
  },
];

function rank(query: string): string[] {
  return rankComposerModelMentions(models, query, (model) => model).map((model) => model.id);
}

describe("rankComposerModelMentions", () => {
  it.each(["", "-", "---", ":/-/:"])(
    "offers no models for a bare or separator-only @%s",
    (query) => {
      expect(rank(query)).toEqual([]);
    },
  );

  it("finds a model under every provider that serves it", () => {
    expect(rank("gpt").toSorted()).toEqual(["opencode:traex-gpt", "traex:gpt"]);
  });

  it("splits words a mention joins with :, / or -", () => {
    expect(rank("opencode:traex")).toEqual(["opencode:traex-gpt"]);
    expect(rank("opencode/gpt")).toEqual(["opencode:traex-gpt"]);
    expect(rank("opencode-gpt")).toEqual(["opencode:traex-gpt"]);
  });

  it("keeps a hyphenated model name whole when it matches", () => {
    expect(rank("gpt-6.1").toSorted()).toEqual(["opencode:traex-gpt", "traex:gpt"]);
  });

  it.each(["src", "g", "agent", "pus"])(
    "does not offer models whose words only contain @%s",
    (query) => {
      expect(rank(query)).toEqual([]);
    },
  );
});

describe("collectComposerModelMentions", () => {
  it("reads back what formatComposerModelMention writes, inside prose", () => {
    const text = `use ${formatComposerModelMention("opencode", "anthropic/opus")}, then model:codex/gpt-5.4.`;
    expect(collectComposerModelMentions(text)).toEqual([
      {
        instanceId: "opencode",
        model: "anthropic/opus",
        source: "model:opencode/anthropic/opus",
        start: 4,
        end: 33,
      },
      { instanceId: "codex", model: "gpt-5.4", source: "model:codex/gpt-5.4", start: 40, end: 59 },
    ]);
  });

  it.each([
    ["(model:codex/gpt-6.1).", ["codex/gpt-6.1"]],
    ['"model:codex/gpt-6.1"', ["codex/gpt-6.1"]],
    ["model:codex/gpt-6.1,model:claudeAgent/sonnet", ["codex/gpt-6.1", "claudeAgent/sonnet"]],
    ["model:codex/gpt-6.1's output", ["codex/gpt-6.1"]],
    ["model:opencode/foo(bar)", ["opencode/foo(bar)"]],
    ["(model:codex/GPT-6.1-Sol[1m]).", ["codex/GPT-6.1-Sol[1m]"]],
    ["model:codex/gpt-6.1" + ")".repeat(128), ["codex/gpt-6.1"]],
  ])("bounds the reference in %s", (text, expected) => {
    const { mentions, rescans } = (() => {
      using split = vi.spyOn(String.prototype, "split");
      const mentions = collectComposerModelMentions(text);
      return { mentions, rescans: split.mock.calls.length };
    })();
    expect(mentions.map(({ instanceId, model }) => `${instanceId}/${model}`)).toEqual(expected);
    expect(rescans).toBeLessThanOrEqual(expected.length * 4);
  });

  it.each(["remodel:codex/gpt", "model:codex", "model:/gpt", "model:codex/.", "model:1x/gpt"])(
    "ignores %s",
    (text) => {
      expect(collectComposerModelMentions(text)).toEqual([]);
    },
  );
});

it("addresses only leading model chips, leaving body references and deduplicating targets", () => {
  const lead = leadingComposerModelMentions(
    "model:codex/gpt-6 model:codex/gpt-6 model:claude/opus Please compare model:codex/gpt-5",
  );
  expect(lead.targets.map((target) => target.source)).toEqual([
    "model:codex/gpt-6",
    "model:claude/opus",
  ]);
  expect(lead.body).toBe("Please compare model:codex/gpt-5");
  expect(leadingComposerModelMentions("Ask model:codex/gpt-6").targets).toEqual([]);
});

it("finds leading chips behind the reply reference the composer puts first", () => {
  const reply = "[Earlier answer](t3-context://v1/response/response_1)";
  const lead = leadingComposerModelMentions(`${reply} model:codex/gpt-6 Check this`);
  expect(lead.targets.map((target) => target.source)).toEqual(["model:codex/gpt-6"]);
  expect(lead.body).toBe(`${reply} Check this`);
});

it("addresses leading thread chips only for members, and stops at any other chip", () => {
  const member = "[Codex](t3-context://v1/thread/thread_member)";
  const other = "[Notes](t3-context://v1/thread/thread_other)";
  const isMember = (contextId: string) => contextId === "thread_member";
  const lead = leadingComposerAddressees(`${member} model:claude/opus Now?`, isMember);
  expect(lead.targets).toMatchObject([
    { kind: "thread", contextId: "thread_member" },
    { kind: "model", mention: { source: "model:claude/opus" } },
  ]);
  expect(lead.body).toBe("Now?");
  const reference = leadingComposerAddressees(`${other} ${member} Read this`, isMember);
  expect(reference.targets).toEqual([]);
  expect(reference.body).toBe(`${other} ${member} Read this`);
});

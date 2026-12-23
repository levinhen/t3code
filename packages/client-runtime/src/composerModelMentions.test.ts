import { describe, expect, it, vi } from "vite-plus/test";

import {
  collectComposerModelMentions,
  composerModelMentionsToPlainText,
  formatComposerModelMention,
  leadingComposerModelMentions,
  rankComposerModelMentions,
} from "./composerModelMentions.ts";
import {
  addresseesBesides,
  leadingComposerAddressees,
} from "@t3tools/shared/composerModelMentions";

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

describe("a mention of a new one of a model", () => {
  const neon = formatComposerModelMention("agy", "neon");
  const freshNeon = formatComposerModelMention("agy", "neon", true);
  const gpt = formatComposerModelMention("codex", "gpt-6");

  it("is told apart from one that continues", () => {
    expect(collectComposerModelMentions(`${freshNeon} and ${neon}`)).toMatchObject([
      { instanceId: "agy", model: "neon", fresh: true, source: freshNeon, start: 0 },
      { instanceId: "agy", model: "neon", fresh: false, source: neon },
    ]);
    expect(
      leadingComposerModelMentions(`${neon} ${freshNeon} go`).targets.map((target) => target.fresh),
    ).toEqual([false, true]);
  });

  it.each([
    `${neon} 、${gpt} go`,
    `${neon} 和 ${gpt} go`,
    `${neon} and ${gpt} go`,
    `${neon}，${gpt} ，go`,
  ])("addresses both models in %s", (text) => {
    const { targets, body } = leadingComposerModelMentions(text);
    expect(targets.map((target) => target.source)).toEqual([neon, gpt]);
    expect(body).toBe("go");
  });

  it("leaves a separator that no model follows in the request", () => {
    expect(leadingComposerModelMentions(`${neon} and then go`)).toMatchObject({
      targets: [{ source: neon }],
      body: "and then go",
    });
  });
});

describe("rankComposerModelMentions", () => {
  it.each([""])("offers no models for a bare or separator-only @%s", (query) => {
    expect(rank(query)).toEqual([]);
  });

  it("finds a model under every provider that serves it", () => {
    expect(rank("gpt").toSorted()).toEqual(["opencode:traex-gpt", "traex:gpt"]);
  });

  it("finds a model by its provider-qualified slug even when the display name omits it", () => {
    const candidate = {
      name: "Kimi K2.5",
      slug: "moonshotai/kimi-k2.5",
      driverKind: "pi",
      providerDisplayName: "Pi",
    };
    expect(rankComposerModelMentions([candidate], candidate.slug, (model) => model)).toEqual([
      candidate,
    ]);
  });

  it("matches accents by meaning, not encoding, and keeps marks inside words", () => {
    const accented = [
      { id: "cafe", name: "Caf\u00e9 Pro", driverKind: "pi", providerDisplayName: "Pi" },
      // Cyrillic х + combining diaeresis has no precomposed form and is not folded, so the mark stays inside the word.
      { id: "cyrillic", name: "Х\u0308уз", driverKind: "pi", providerDisplayName: "Pi" },
    ];
    const rankAccented = (query: string) =>
      rankComposerModelMentions(accented, query, (model) => model).map((model) => model.id);
    expect(rankAccented("cafe\u0301")).toEqual(["cafe"]);
    expect(rankAccented("уз")).toEqual([]);
  });

  it("splits words a mention joins with :, / or -", () => {
    expect(rank("opencode:traex")).toEqual(["opencode:traex-gpt"]);
    expect(rank("opencode/gpt")).toEqual(["opencode:traex-gpt"]);
    expect(rank("opencode-gpt")).toEqual(["opencode:traex-gpt"]);
  });

  it.each(["g", "pus"])("does not offer models whose words only contain @%s", (query) => {
    expect(rank(query)).toEqual([]);
  });
});

describe("collectComposerModelMentions", () => {
  it("reads back what formatComposerModelMention writes, inside prose", () => {
    const text = `use ${formatComposerModelMention("opencode", "anthropic/opus")}, then model:codex/gpt-5.4.`;
    expect(collectComposerModelMentions(text)).toEqual([
      {
        instanceId: "opencode",
        model: "anthropic/opus",
        fresh: false,
        source: "model:opencode/anthropic/opus",
        start: 4,
        end: 33,
      },
      {
        instanceId: "codex",
        model: "gpt-5.4",
        fresh: false,
        source: "model:codex/gpt-5.4",
        start: 40,
        end: 59,
      },
    ]);
  });

  it.each([
    ["(model:codex/gpt-6.1).", ["codex/gpt-6.1"]],
    ["(model:codex/GPT-6.1-Sol[1m]).", ["codex/GPT-6.1-Sol[1m]"]],
    ["[model:codex/gpt-5.4](https://example.com)", ["codex/gpt-5.4"]],
    ["(model:codex/gpt-5.4)(fast)", ["codex/gpt-5.4"]],
    ["(model:codex/gpt-5.4)[1]", ["codex/gpt-5.4"]],
  ])("bounds the reference in %s", (text, expected) => {
    const { mentions, rescans } = (() => {
      using split = vi.spyOn(String.prototype, "split");
      const mentions = collectComposerModelMentions(text);
      return { mentions, rescans: split.mock.calls.length };
    })();
    expect(mentions.map(({ instanceId, model }) => `${instanceId}/${model}`)).toEqual(expected);
    expect(rescans).toBeLessThanOrEqual(expected.length * 4);
  });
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

it("leaves the thread's own agent out of the others a message goes to", () => {
  const host = { instanceId: "claude", model: "opus" };
  const isMember = (contextId: string) => contextId === "thread_member";
  const others = (text: string) =>
    addresseesBesides(host, leadingComposerAddressees(text, isMember).targets).length;
  expect(others("model:claude/opus Look")).toBe(0);
  expect(others("model:claude/opus model:codex/gpt-6 Look")).toBe(1);
  expect(others("[Codex](t3-context://v1/thread/thread_member) Look")).toBe(1);
  expect(others(`${formatComposerModelMention("claude", "opus", true)} Look`)).toBe(1);
});

describe("composerModelMentionsToPlainText", () => {
  it("writes known models as their labels and leaves unknown ones raw", () => {
    const labels = new Map([["model:codex/gpt-6.1", "GPT-6.1"]]);
    expect(
      composerModelMentionsToPlainText(
        "Compare model:codex/gpt-6.1. with model:pi/other",
        (source) => labels.get(source),
      ),
    ).toBe("Compare GPT-6.1. with model:pi/other");
  });
});

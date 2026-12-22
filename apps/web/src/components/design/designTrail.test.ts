import type { DesignStep } from "@t3tools/contracts";
import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import type { MessageResolver } from "~/i18n/messages";

import { designHandoffMessage, designTrail } from "./designTrail";

const english = ((message) => mSource(message)) as MessageResolver;

const steps: ReadonlyArray<DesignStep> = [
  { _tag: "Round", round: 1, from: "brief", letters: [], words: "" },
  { _tag: "Round", round: 2, from: "mix", letters: ["A", "C"], words: "the colors of C" },
  { _tag: "Round", round: 3, from: "words", letters: [], words: "more like a receipt" },
  { _tag: "Pick", round: 3, letter: "B" },
  { _tag: "Edit", change: "phone", words: "" },
  { _tag: "HandOff" },
];

describe("designTrail", () => {
  it("names each choice, with the user's own words, and leaves out the hand-off", () => {
    expect(designTrail(steps, english)).toBe(
      "Three directions → Mixed A and C “the colors of C” → “more like a receipt” → Chose B → Added the phone layout",
    );
  });
});

describe("designHandoffMessage", () => {
  const input = {
    design: { steps },
    title: "Pricing",
    file: "/work/app/design/pricing/design.html",
  };

  it("carries the file, the values the controls hold now, and the choices", () => {
    const message = designHandoffMessage(
      {
        ...input,
        contents:
          "<style>:root { --radius: 20px; /* tweak: Corner radius [0..24] */ } p { border-radius: var(--radius) }</style>",
        phone: true,
      },
      english,
    );
    expect(message).toContain("Design file: `/work/app/design/pricing/design.html`");
    expect(message).toContain("The same file has the phone layout");
    expect(message).toContain("Values I settled on: Corner radius 20px");
    expect(message).toContain("How we got there: Three directions → ");
  });

  it("leaves out the lines it has nothing for", () => {
    const message = designHandoffMessage(
      { ...input, design: { steps: [] }, contents: "<p>Pricing</p>", phone: false },
      english,
    );
    expect(message).not.toMatch(/phone layout|Values I settled on|How we got there/);
  });
});

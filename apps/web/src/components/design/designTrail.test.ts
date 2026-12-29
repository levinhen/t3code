import type { DesignStep } from "@t3tools/contracts/designs";
import { designRequest, designRetryMessage } from "@t3tools/shared/designStudio";
import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import type { MessageResolver } from "~/i18n/messages";

import {
  designBoardHandoffMessage,
  designHandoffMessage,
  designMessageText,
  designTrail,
} from "./designTrail";

const english = ((message) => mSource(message)) as MessageResolver;

const steps: ReadonlyArray<DesignStep> = [
  { _tag: "Round", round: 1, from: "brief", letters: [], words: "" },
  { _tag: "Round", round: 2, from: "mix", letters: ["A", "C"], words: "the colors of C" },
  {
    _tag: "Round",
    round: 3,
    from: "mix",
    letters: ["A", "B"],
    sources: [
      { round: 1, letter: "A" },
      { round: 2, letter: "B" },
    ],
    words: "",
  },
  { _tag: "Pick", round: 3, letter: "B" },
  { _tag: "Edit", change: "phone", words: "" },
  { _tag: "HandOff" },
];

describe("designTrail", () => {
  it("names each choice, with the user's own words, and leaves out the hand-off", () => {
    expect(designTrail(steps, english)).toBe(
      "Three directions → Mixed 1A and 1C “the colors of C” → Mixed 1A and 2B → Chose 3B → Added the phone layout",
    );
  });
});

describe("designMessageText", () => {
  const design = { folder: "design/pricing", steps: steps.slice(0, 1) };
  const shown = (request: Parameters<typeof designRequest>[1]) =>
    designMessageText(designRequest(design, request).message, english);

  it("shows what was pressed and selected, and only the user's own words", () => {
    expect(
      shown({
        type: "round",
        from: "mix",
        variants: [
          { round: 1, letter: "A" },
          { round: 1, letter: "C" },
        ],
        words: "the colors of C",
      }),
    ).toEqual({ to: "", about: "Mixed 1A and 1C", words: "the colors of C" });
    expect(
      shown({
        type: "edit",
        change: "words",
        parts: [{ selector: "main > button", tag: "<button>", text: "Buy" }],
        words: "make it green",
      }),
    ).toEqual({ to: "", about: "Buy", words: "make it green" });
    expect(shown({ type: "edit", change: "words", words: "wider" })).toEqual({
      to: "",
      about: "",
      words: "wider",
    });
  });

  it("names a retry and leaves ordinary messages alone", () => {
    expect(designMessageText(designRetryMessage(["a.html"]), english)).toEqual({
      to: "",
      about: "Finish the last step",
      words: "",
    });
    expect(designMessageText("Why is the header so tall?", english)).toBeNull();
  });

  it("keeps the chip of the screen a message went to", () => {
    const chip = "[Sign in](t3-context://v1/thread/thread_sub)";
    const { message } = designRequest(design, { type: "edit", change: "words", words: "wider" });
    expect(designMessageText(`${chip} ${message}`, english)).toEqual({
      to: chip,
      about: "",
      words: "wider",
    });
  });
});

describe("designBoardHandoffMessage", () => {
  it("lists every screen with its file and what was settled for it", () => {
    const message = designBoardHandoffMessage(
      {
        title: "Shop",
        screens: [
          {
            name: "Sign in",
            purpose: "Enter with a mail address",
            file: "/work/app/design/shop/sign-in/design.html",
            phone: true,
            values: "Corner radius 20px",
            trail: "Three directions → Chose 1B",
            old: true,
          },
          {
            name: "List",
            purpose: "",
            file: "/work/app/design/shop/list/design.html",
            phone: false,
            values: "",
            trail: "",
            old: false,
          },
        ],
      },
      english,
    );
    expect(message).toMatchInlineSnapshot(`
      "Build these screens in the project: Shop

      - **Sign in**: Enter with a mail address
        Design file: \`/work/app/design/shop/sign-in/design.html\`
        The same file has the phone layout, in its media queries.
        Values I settled on: Corner radius 20px
        How we got there: Three directions → Chose 1B
        Skip the \`old/\` folder beside it: those are drafts I gave up on.

      - **List**
        Design file: \`/work/app/design/shop/list/design.html\`

      Read all design files first and build what they share once. Use the project's own components and style variables rather than copying their CSS."
    `);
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
    expect(message).not.toMatch(/phone layout|Values I settled on|How we got there|old\//);
  });

  it("tells the builder to pass by what is set aside now", () => {
    const messageAfter = (...moves: ReadonlyArray<boolean>) =>
      designHandoffMessage(
        {
          ...input,
          design: {
            steps: [
              ...steps,
              ...moves.map((aside): DesignStep => ({
                _tag: "SetAside",
                variants: [{ round: 1, letter: "A" }],
                aside,
              })),
            ],
          },
          contents: "",
          phone: false,
        },
        english,
      );
    expect(messageAfter(true)).toContain("Skip the `old/` folder");
    expect(messageAfter(true, false)).not.toContain("old/");
  });
});

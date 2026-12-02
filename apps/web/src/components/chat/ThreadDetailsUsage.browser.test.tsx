import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { ThreadDetailsContext } from "./ThreadDetailsUsage";

const usage: ContextWindowSnapshot = {
  usedTokens: 52_000,
  totalProcessedTokens: null,
  maxTokens: 200_000,
  remainingTokens: 148_000,
  usedPercentage: 26,
  remainingPercentage: 74,
  inputTokens: null,
  cachedInputTokens: null,
  outputTokens: null,
  reasoningOutputTokens: null,
  lastUsedTokens: null,
  lastInputTokens: null,
  lastCachedInputTokens: null,
  lastOutputTokens: null,
  lastReasoningOutputTokens: null,
  toolUses: null,
  durationMs: null,
  compactsAutomatically: true,
  autoCompactThreshold: null,
  cost: null,
  updatedAt: "2026-12-02T08:00:00.000Z",
};

it("shows the share used and splits the window by what fills it", async () => {
  await using screen = await render(
    <div className="w-72">
      <ThreadDetailsContext
        usage={usage}
        breakdown={{ systemPrompt: 3_000, systemTools: 15_000, mcpTools: 4_000 }}
      />
    </div>,
  );
  const row = screen.getByLabelText("Context: 26% used");
  await expect.element(row).toHaveTextContent("Context26%");

  await userEvent.hover(row);
  const tokens = page.getByText("52,000 of 200,000 tokens");
  await expect.element(tokens).toBeVisible();
  const tooltip = tokens.element().parentElement?.textContent;
  expect(tooltip).toContain("System prompt3k1.5%");
  expect(tooltip).toContain("System tools15k7.5%");
  expect(tooltip).toContain("MCP tools4k2%");
  expect(tooltip).toContain("Messages30k15%");
  expect(tooltip).toContain("Free space148k74%");
});

it("leaves the breakdown out when the provider reports none", async () => {
  await using screen = await render(<ThreadDetailsContext usage={usage} breakdown={null} />);
  await userEvent.hover(screen.getByLabelText("Context: 26% used"));
  await expect.element(page.getByText("52,000 of 200,000 tokens")).toBeVisible();
  await expect.element(page.getByText("Messages")).not.toBeInTheDocument();
});

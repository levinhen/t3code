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
  autoCompactWindow: null,
  cost: null,
  updatedAt: "2026-12-02T08:00:00.000Z",
};

it("expands the row to split the window by what fills it", async () => {
  await using screen = await render(
    <div className="dropdown-glass w-72 rounded-2xl">
      <ThreadDetailsContext
        usage={usage}
        breakdown={{ systemPrompt: 3_000, systemTools: 15_000, mcpTools: 4_000 }}
      />
    </div>,
  );
  const row = screen.getByRole("button", { name: "Context: 26% used" });
  await expect.element(row).toHaveTextContent("Context26% · 52k/200k");
  await expect.element(row).toHaveAttribute("aria-expanded", "false");
  await expect.element(screen.getByText("Messages")).not.toBeInTheDocument();

  await userEvent.click(row);
  await expect.element(row).toHaveAttribute("aria-expanded", "true");
  await expect.element(screen.getByText("Messages")).toBeVisible();
  const breakdown = screen.container.querySelector("[data-thread-details-context-breakdown]");
  expect(breakdown?.textContent).toContain("System prompt3k1.5%");
  expect(breakdown?.textContent).toContain("System tools15k7.5%");
  expect(breakdown?.textContent).toContain("MCP tools4k2%");
  expect(breakdown?.textContent).toContain("Messages30k15%");
  expect(breakdown?.textContent).toContain("Free space148k74%");

  await userEvent.click(row);
  await expect.element(screen.getByText("Messages")).not.toBeInTheDocument();
});

it("keeps the row a plain summary when the provider reports no breakdown", async () => {
  await using screen = await render(<ThreadDetailsContext usage={usage} breakdown={null} />);
  await expect.element(screen.getByRole("button")).not.toBeInTheDocument();
  await userEvent.hover(screen.getByLabelText("Context: 26% used"));
  await expect.element(page.getByText("52,000 of 200,000 tokens")).toBeVisible();
});

it("measures context against a compaction window below the model's", async () => {
  await using screen = await render(
    <ThreadDetailsContext
      usage={{
        ...usage,
        usedTokens: 200_000,
        maxTokens: 1_000_000,
        autoCompactThreshold: 367_000,
        autoCompactWindow: 400_000,
      }}
      breakdown={{ systemTools: 10_000 }}
    />,
  );
  const row = screen.getByRole("button", { name: "Context: 50% used" });
  await expect.element(row).toHaveTextContent("Context50% · 200k/400k");
  await userEvent.click(row);
  const breakdown = screen.container.querySelector("[data-thread-details-context-breakdown]");
  expect(breakdown?.textContent).toContain("Messages190k47.5%");
  expect(breakdown?.textContent).toContain("Free space200k50%");
});

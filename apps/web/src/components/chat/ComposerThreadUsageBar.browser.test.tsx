import "~/index.css";
import "~/threadChat.css";

import {
  CopyIcon,
  GitForkIcon,
  LanguagesIcon,
  ReplyIcon,
  Share2Icon,
  Volume2Icon,
} from "lucide-react";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { Button } from "../ui/button";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { ComposerSurface } from "./ComposerSurface";
import { ComposerThreadUsageBar, TurnTokenUsageBadge } from "./ComposerThreadUsageBar";

const SAMPLE_TURN_USAGE = {
  inputTokens: 41_400,
  cachedInputTokens: 38_000,
  outputTokens: 800,
  totalTokens: 42_200,
  cacheHitRate: 38_000 / 41_400,
  durationMs: 10_000,
  outputTokensPerSecond: 80,
} as const;

const SAMPLE_THREAD_USAGE = {
  turns: 4,
  steps: 15,
  inputTokens: 508_600,
  cachedInputTokens: 468_000,
  outputTokens: 2_400,
  totalTokens: 511_000,
  cacheHitRate: 0.92,
  durationMs: 30_000,
  outputTokensPerSecond: 80,
  lastTurn: {
    inputTokens: 120_000,
    cachedInputTokens: 110_000,
    outputTokens: 900,
    totalTokens: 120_900,
    cacheHitRate: 110_000 / 120_000,
    durationMs: 10_000,
    outputTokensPerSecond: 90,
  },
} as const;

const SAMPLE_CONTEXT_WINDOW = {
  usedTokens: 30_000,
  maxTokens: 200_000,
  remainingTokens: 170_000,
  usedPercentage: 15,
  remainingPercentage: 85,
  inputTokens: 28_500,
  cachedInputTokens: 26_000,
  outputTokens: 1_500,
  updatedAt: "2026-11-24T10:05:00Z",
} as const;

it("renders per-turn consumed tokens and thread summary metrics below the composer", async () => {
  await using screen = await render(
    <SharedTooltipProvider>
      <div>
        <TurnTokenUsageBadge usage={SAMPLE_TURN_USAGE} />
        <ComposerThreadUsageBar
          threadUsage={SAMPLE_THREAD_USAGE}
          contextWindow={SAMPLE_CONTEXT_WINDOW}
          contextBreakdown={null}
        />
      </div>
    </SharedTooltipProvider>,
  );

  await expect.element(screen.getByText("Usage 42.2K tok")).toBeInTheDocument();
  await expect.element(screen.getByText("4 turns 15 steps · 80 tok/s")).toBeInTheDocument();
  await expect.element(screen.getByText("511K tok · Cache hit 92%")).toBeInTheDocument();
  await expect.element(screen.getByText("15%")).toBeInTheDocument();
});

it("renders localized Chinese usage readouts matching the chat composer design", async () => {
  await page.viewport(840, 320);
  document.documentElement.classList.add("dark");
  try {
    await using screen = await render(
      <SharedTooltipProvider>
        <div
          data-thread-chat=""
          data-preview-card=""
          className="w-[760px] bg-background p-6 text-foreground"
        >
          <div className="mb-4 flex items-center gap-2 px-1 text-xs tabular-nums">
            <Button type="button" size="xs" variant="ghost-muted" aria-label="复制">
              <CopyIcon className="size-3" />
            </Button>
            <Button type="button" size="xs" variant="ghost-muted" aria-label="翻译">
              <LanguagesIcon className="size-3" />
            </Button>
            <Button type="button" size="xs" variant="ghost-muted" aria-label="分支">
              <GitForkIcon className="size-3" />
            </Button>
            <Button type="button" size="xs" variant="ghost-muted" aria-label="回复">
              <ReplyIcon className="size-3" />
            </Button>
            <Button type="button" size="xs" variant="ghost-muted" aria-label="引用">
              <Share2Icon className="size-3" />
            </Button>
            <Button type="button" size="xs" variant="ghost-muted" aria-label="朗读">
              <Volume2Icon className="size-3" />
            </Button>
            <TurnTokenUsageBadge usage={SAMPLE_TURN_USAGE} className="ms-0.5" />
            <p className="text-xs text-muted-foreground tabular-nums">14:24</p>
          </div>
          <ComposerSurface.Shell contextRow>
            <ComposerSurface.Host>
              <div className="flex flex-col gap-5 px-4 py-3.5">
                <p className="text-sm text-muted-foreground">
                  发消息或创建任务，/ 调用指令，@ 文件或对话
                </p>
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>工作区内修改</span>
                  <span>GPT-6.3 Astra</span>
                </div>
              </div>
            </ComposerSurface.Host>
            <ComposerThreadUsageBar
              threadUsage={SAMPLE_THREAD_USAGE}
              contextWindow={SAMPLE_CONTEXT_WINDOW}
              contextBreakdown={null}
            />
          </ComposerSurface.Shell>
        </div>
      </SharedTooltipProvider>,
      { locale: "zh" },
    );

    await expect.element(screen.getByText("用量 42.2K tok")).toBeInTheDocument();
    await expect.element(screen.getByText("4 轮 15 步 · 80 tok/s")).toBeInTheDocument();
    await expect.element(screen.getByText("511K tok · 缓存命中 92%")).toBeInTheDocument();
    await expect.element(screen.getByText("15%")).toBeInTheDocument();
  } finally {
    document.documentElement.classList.remove("dark");
  }
});

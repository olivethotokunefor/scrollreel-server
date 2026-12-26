import type { Page } from 'playwright';

interface AutoScrollOptions {
  maxHeightPx: number;
  viewportHeight: number;
}

const STEP_DELAY_MS = 220;
const SETTLE_DELAY_MS = 400;
const TOP_SETTLE_DELAY_MS = 200;
const MAX_SCROLL_STEPS = 25;

/**
 * Scrolls down the page incrementally to trigger lazy-loaded content
 * (stopping at maxHeightPx so infinite-scroll pages cannot loop forever),
 * waits briefly for visible images to settle, then returns to the top.
 */
export async function scrollToLoadLazyContent(
  page: Page,
  { maxHeightPx, viewportHeight }: AutoScrollOptions,
): Promise<number> {
  const stepSize = Math.max(400, Math.floor(viewportHeight * 0.85));

  await page.evaluate(
    async ({ maxHeight, step, delayMs, maxSteps }) => {
      const getHeight = () =>
        Math.max(
          document.documentElement?.scrollHeight ?? 0,
          document.body?.scrollHeight ?? 0,
        );

      let currentY = 0;
      for (let i = 0; i < maxSteps; i += 1) {
        const pageHeight = getHeight();
        const targetCap = Math.min(pageHeight, maxHeight);
        if (currentY + window.innerHeight >= targetCap) {
          break;
        }

        currentY = Math.min(currentY + step, Math.max(0, targetCap - window.innerHeight));
        window.scrollTo({ top: currentY, behavior: 'instant' });
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }

      // Wait briefly for any triggered <img> elements to finish decoding
      const images = Array.from(document.querySelectorAll('img')).slice(0, 60);
      await Promise.race([
        Promise.allSettled(
          images.map((img) =>
            img.complete
              ? Promise.resolve()
              : new Promise<void>((resolve) => {
                  img.addEventListener('load', () => resolve(), { once: true });
                  img.addEventListener('error', () => resolve(), { once: true });
                }),
          ),
        ),
        new Promise((resolve) => setTimeout(resolve, 2500)),
      ]);
    },
    {
      maxHeight: maxHeightPx,
      step: stepSize,
      delayMs: STEP_DELAY_MS,
      maxSteps: MAX_SCROLL_STEPS,
    },
  );

  await page.waitForTimeout(SETTLE_DELAY_MS);

  // Scroll back to the very top so sticky headers & hero sit naturally
  const finalHeight = await page.evaluate(() => {
    window.scrollTo({ top: 0, behavior: 'instant' });
    return Math.max(
      document.documentElement?.scrollHeight ?? 0,
      document.body?.scrollHeight ?? 0,
    );
  });

  await page.waitForTimeout(TOP_SETTLE_DELAY_MS);
  return finalHeight;
}

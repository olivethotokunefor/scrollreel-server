import { chromium, type Browser, type BrowserContext, type Route } from 'playwright';
import { assertSafeUrl, UnsafeUrlError } from '../security/urlGuard.js';
import {
  MAX_CAPTURE_HEIGHT_PX,
  VIEWPORT_CONFIGS,
  type CaptureResult,
  type DeviceType,
} from '../types/capture.js';
import { scrollToLoadLazyContent } from './autoScroll.js';
import { captureQueue } from './captureQueue.js';

const NAVIGATION_TIMEOUT_MS = 20_000;
const SCREENSHOT_TIMEOUT_MS = 15_000;
const TOTAL_CAPTURE_TIMEOUT_MS = 35_000;
const NETWORK_IDLE_FALLBACK_MS = 3_000;
const MAX_REDIRECTS = 5;

const SAFE_SUBRESOURCE_PROTOCOLS = new Set(['data:', 'blob:']);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
// Heavy live streams never help a static screenshot and consume scarce RAM.
const BLOCKED_RESOURCE_TYPES = new Set(['media', 'websocket', 'eventsource']);

const LAUNCH_ARGS = [
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--disable-dev-shm-usage',
  '--disable-gpu',
  '--disable-extensions',
  '--disable-background-networking',
  '--disable-default-apps',
  '--disable-sync',
  '--disable-translate',
  '--metrics-recording-only',
  '--mute-audio',
  '--no-first-run',
  '--js-flags=--max-old-space-size=256',
];

let activeBrowserRef: Browser | null = null;
let activeContextRef: BrowserContext | null = null;

/**
 * Forces closure of any running capture context/browser (used during graceful
 * shutdown and hard timeouts so Chromium cannot linger in memory).
 */
export async function closeActiveBrowser(): Promise<void> {
  const ctx = activeContextRef;
  const br = activeBrowserRef;
  activeContextRef = null;
  activeBrowserRef = null;

  await ctx?.close().catch(() => {});
  await br?.close().catch(() => {});
}

function readPngDimensions(
  buffer: Buffer,
  fallbackWidth: number,
  fallbackHeight: number,
): { width: number; height: number } {
  // PNG IHDR width/height live at big-endian uint32 offsets 16 and 20.
  if (buffer.length >= 24 && buffer.toString('ascii', 12, 16) === 'IHDR') {
    return {
      width: buffer.readUInt32BE(16),
      height: buffer.readUInt32BE(20),
    };
  }
  return { width: fallbackWidth, height: fallbackHeight };
}

function withHardTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  onTimeout: () => Promise<void>,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      void onTimeout().finally(() => {
        reject(new Error(`Capture timeout after ${timeoutMs}ms`));
      });
    }, timeoutMs);

    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

async function runCapture(
  safeInitialUrl: string,
  device: DeviceType,
): Promise<CaptureResult> {
  const viewport = VIEWPORT_CONFIGS[device];
  let browser: Browser | null = null;
  let context: BrowserContext | null = null;
  let blockedMainFrameError: UnsafeUrlError | null = null;
  let redirectCount = 0;

  try {
    browser = await chromium.launch({
      headless: true,
      args: LAUNCH_ARGS,
    });
    activeBrowserRef = browser;

    context = await browser.newContext({
      viewport: { width: viewport.width, height: viewport.height },
      deviceScaleFactor: viewport.deviceScaleFactor,
      isMobile: viewport.isMobile,
      hasTouch: viewport.hasTouch,
      reducedMotion: 'reduce',
    });
    activeContextRef = context;

    const page = await context.newPage();
    page.setDefaultTimeout(NAVIGATION_TIMEOUT_MS);

    await page.route('**/*', async (route: Route) => {
      const request = route.request();
      const reqUrl = request.url();
      const isMainNavigation =
        request.isNavigationRequest() && request.frame() === page.mainFrame();

      if (!isMainNavigation && BLOCKED_RESOURCE_TYPES.has(request.resourceType())) {
        await route.abort('blockedbyclient');
        return;
      }

      let parsed: URL;
      try {
        parsed = new URL(reqUrl);
      } catch {
        await route.abort('blockedbyclient');
        return;
      }

      if (
        !isMainNavigation &&
        SAFE_SUBRESOURCE_PROTOCOLS.has(parsed.protocol)
      ) {
        await route.continue();
        return;
      }

      try {
        await assertSafeUrl(reqUrl);
      } catch (err) {
        if (isMainNavigation && err instanceof UnsafeUrlError) {
          blockedMainFrameError = err;
        }
        await route.abort('blockedbyclient');
        return;
      }

      if (!isMainNavigation) {
        await route.continue();
        return;
      }

      // Manually check every redirect hop before Chromium follows it.
      try {
        const response = await route.fetch({
          maxRedirects: 0,
          timeout: NAVIGATION_TIMEOUT_MS,
        });

        const status = response.status();
        const location = response.headers()['location'];

        if (REDIRECT_STATUSES.has(status) && location) {
          redirectCount += 1;
          if (redirectCount > MAX_REDIRECTS) {
            blockedMainFrameError = new UnsafeUrlError(
              'Too many redirects while loading that page.',
              'TOO_MANY_REDIRECTS',
            );
            await response.dispose().catch(() => {});
            await route.abort('blockedbyclient');
            return;
          }

          let nextUrl: string;
          try {
            nextUrl = new URL(location, reqUrl).href;
          } catch {
            blockedMainFrameError = new UnsafeUrlError(
              'The website redirected to an invalid URL.',
              'INVALID_REDIRECT',
            );
            await response.dispose().catch(() => {});
            await route.abort('blockedbyclient');
            return;
          }

          try {
            await assertSafeUrl(nextUrl);
          } catch (err) {
            blockedMainFrameError =
              err instanceof UnsafeUrlError
                ? err
                : new UnsafeUrlError(
                    'The website redirected to a blocked address.',
                    'UNSAFE_REDIRECT',
                  );
            await response.dispose().catch(() => {});
            await route.abort('blockedbyclient');
            return;
          }
        }

        await route.fulfill({ response });
      } catch {
        await route.abort('failed');
      }
    });

    try {
      await page.goto(safeInitialUrl, {
        waitUntil: 'domcontentloaded',
        timeout: NAVIGATION_TIMEOUT_MS,
      });
    } catch (err) {
      if (blockedMainFrameError) {
        throw blockedMainFrameError;
      }
      throw err;
    }

    if (blockedMainFrameError) {
      throw blockedMainFrameError;
    }

    await assertSafeUrl(page.url());

    await page
      .waitForLoadState('networkidle', { timeout: NETWORK_IDLE_FALLBACK_MS })
      .catch(() => {});

    await page
      .evaluate(() =>
        Promise.race([
          document.fonts?.ready ?? Promise.resolve(),
          new Promise((resolve) => setTimeout(resolve, 2000)),
        ]),
      )
      .catch(() => {});

    const pageHeight = await scrollToLoadLazyContent(page, {
      maxHeightPx: MAX_CAPTURE_HEIGHT_PX,
      viewportHeight: viewport.height,
    });

    const cappedHeight = Math.max(
      viewport.height,
      Math.min(pageHeight, MAX_CAPTURE_HEIGHT_PX),
    );
    const truncated = pageHeight > MAX_CAPTURE_HEIGHT_PX;

    const buffer = truncated
      ? await page.screenshot({
          type: 'png',
          fullPage: true,
          animations: 'disabled',
          clip: {
            x: 0,
            y: 0,
            width: viewport.width,
            height: MAX_CAPTURE_HEIGHT_PX,
          },
          timeout: SCREENSHOT_TIMEOUT_MS,
        })
      : await page.screenshot({
          type: 'png',
          fullPage: true,
          animations: 'disabled',
          timeout: SCREENSHOT_TIMEOUT_MS,
        });

    const actualSize = readPngDimensions(
      buffer,
      viewport.width * viewport.deviceScaleFactor,
      cappedHeight * viewport.deviceScaleFactor,
    );

    return {
      buffer,
      contentType: 'image/png',
      width: actualSize.width,
      height: actualSize.height,
      truncated,
      finalUrl: page.url(),
    };
  } finally {
    if (activeContextRef === context) activeContextRef = null;
    if (activeBrowserRef === browser) activeBrowserRef = null;

    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
  }
}

/**
 * Validates the URL against SSRF rules immediately, then queues the capture
 * so only one Chromium instance ever runs at a time.
 */
export async function captureWebsite(
  targetUrl: string,
  device: DeviceType,
  signal?: AbortSignal,
): Promise<CaptureResult> {
  const safeUrl = await assertSafeUrl(targetUrl);

  return captureQueue.enqueue(
    () =>
      withHardTimeout(
        runCapture(safeUrl.href, device),
        TOTAL_CAPTURE_TIMEOUT_MS,
        closeActiveBrowser,
      ),
    signal,
  );
}

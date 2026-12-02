import { chromium, type BrowserContext } from 'playwright';
import { join } from 'node:path';
import { log } from './events.js';
import { m } from './i18n.js';

// A dedicated browser profile, separate from the user's own browser.
// Uses an installed Chrome or Edge first so no browser download is needed.
let context: BrowserContext | null = null;
let launching: Promise<BrowserContext> | null = null;

const MAX_PAGE_CHARS = 12_000;

async function launch(dataDir: string, headless: boolean): Promise<BrowserContext> {
  const userDataDir = join(dataDir, 'browser-profile');
  const errors: string[] = [];
  for (const channel of ['chrome', 'msedge', undefined] as const) {
    try {
      const ctx = await chromium.launchPersistentContext(userDataDir, {
        channel,
        headless,
        viewport: { width: 1280, height: 900 },
        locale: 'tr-TR',
      });
      log('info', `Tarayıcı başlatıldı (${channel ?? 'chromium'})`);
      return ctx;
    } catch (err) {
      errors.push(`${channel ?? 'chromium'}: ${err instanceof Error ? err.message.split('\n')[0] : err}`);
    }
  }
  throw new Error(`Tarayıcı başlatılamadı. ${errors.join(' | ')}`);
}

export async function getBrowser(dataDir: string, headless: boolean): Promise<BrowserContext> {
  if (context) return context;
  if (!launching) {
    launching = launch(dataDir, headless).then((ctx) => {
      context = ctx;
      ctx.on('close', () => {
        context = null;
      });
      return ctx;
    });
    launching.catch(() => undefined).finally(() => {
      launching = null;
    });
  }
  return launching;
}

export async function closeBrowser(): Promise<void> {
  await context?.close().catch(() => undefined);
  context = null;
}

function assertHttpUrl(url: string): URL {
  const u = new URL(url);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Yalnızca http(s) adresleri açılabilir');
  return u;
}

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

export class HumanVerificationRequired extends Error {}

const CHALLENGE = /(captcha|confirm this search was made by a human|unusual traffic|robot olmadığınızı|doğrulama gerekiyor|verify you are human)/i;

/** Bing wraps result links as bing.com/ck/a?...&u=a1<base64url>; unwrap to the real target. */
function unwrapBing(href: string): string {
  try {
    const u = new URL(href);
    if (!u.hostname.endsWith('bing.com')) return href;
    const enc = u.searchParams.get('u');
    if (enc?.startsWith('a1')) return Buffer.from(enc.slice(2), 'base64url').toString('utf8');
  } catch {
    /* keep raw */
  }
  return href;
}

/**
 * Search through a normal browser page. If the engine shows a human-verification challenge,
 * we stop and report it — challenges are never solved or bypassed automatically.
 */
export async function webSearch(dataDir: string, headless: boolean, query: string): Promise<SearchResult[]> {
  const ctx = await getBrowser(dataDir, headless);
  const page = await ctx.newPage();
  try {
    await page.goto(`https://www.bing.com/search?q=${encodeURIComponent(query)}&setlang=tr&cc=TR`, {
      waitUntil: 'domcontentloaded',
      timeout: 30_000,
    });
    await page.waitForSelector('li.b_algo', { timeout: 8_000 }).catch(() => undefined);
    const bodyText = await page.evaluate(() => document.body?.innerText?.slice(0, 2000) ?? '');
    const results = await page.$$eval('li.b_algo', (nodes) =>
      nodes.slice(0, 8).map((n) => {
        const a = n.querySelector('h2 a') as HTMLAnchorElement | null;
        const snippet = n.querySelector('.b_caption p, p')?.textContent ?? '';
        return { title: a?.textContent?.trim() ?? '', href: a?.href ?? '', snippet: snippet.trim() };
      }),
    );
    if (results.length === 0 && CHALLENGE.test(bodyText)) {
      throw new HumanVerificationRequired(
        m('browser.captcha'),
      );
    }
    return results.map((r) => ({ title: r.title, url: unwrapBing(r.href), snippet: r.snippet })).filter((r) => r.url.startsWith('http'));
  } finally {
    await page.close().catch(() => undefined);
  }
}

export async function openPage(
  dataDir: string,
  headless: boolean,
  url: string,
  maxChars = MAX_PAGE_CHARS,
): Promise<{ url: string; title: string; text: string }> {
  assertHttpUrl(url);
  const ctx = await getBrowser(dataDir, headless);
  const page = await ctx.newPage();
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page.waitForTimeout(800);
    const title = await page.title();
    const text = await page.evaluate(() => (document.body?.innerText ?? '').replace(/\n{3,}/g, '\n\n'));
    return { url: page.url(), title, text: text.slice(0, maxChars) };
  } finally {
    await page.close().catch(() => undefined);
  }
}

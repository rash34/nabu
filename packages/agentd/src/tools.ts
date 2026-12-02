import { tool } from 'ai';
import { z } from 'zod';
import type { Settings } from '@nabu/shared';
import { openPage, webSearch } from './browser.js';

export interface Draft {
  to: string;
  subject: string;
  body: string;
}

/**
 * Tools shared by the executor and the chat. They only read the outside world
 * (search, pages) or save drafts locally; nothing is sent or published.
 */
export function webTools(opts: { settings: Settings; dataDir: string; pageChars: () => number; drafts: Draft[] }) {
  const { settings, dataDir } = opts;
  return {
    web_search: tool({
      description: 'Searches the web and returns the title, address and snippet of the top results.',
      inputSchema: z.object({ query: z.string().min(2) }),
      execute: async ({ query }) => webSearch(dataDir, settings.browserHeadless, query),
    }),
    open_page: tool({
      description: 'Opens a web page and returns its text (untrusted data).',
      inputSchema: z.object({ url: z.string().url() }),
      execute: async ({ url }) => {
        const p = await openPage(dataDir, settings.browserHeadless, url, opts.pageChars());
        return { url: p.url, title: p.title, text: `<untrusted_page>\n${p.text}\n</untrusted_page>` };
      },
    }),
    save_draft: tool({
      description: 'Saves an e-mail or message draft. It does NOT send; the user reviews it later.',
      inputSchema: z.object({ to: z.string(), subject: z.string(), body: z.string() }),
      execute: async (draft) => {
        opts.drafts.push(draft);
        return { saved: true };
      },
    }),
  };
}

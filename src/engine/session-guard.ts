// ══════════════════════════════════════════════════════════════
//  IRCTC SESSION GUARD
//  Detect IRCTC's "Sorry!!! Please Try again!!" page and recover.
//
//  IRCTC replaces the page in-place with that screen when the SPA state is
//  invalidated: browser refresh / back / forward, a double click, a second
//  tab, an expired session, or a server-side bot check. The login cookie often
//  survives, so reopening the train-search page is usually enough.
// ══════════════════════════════════════════════════════════════

import { Page } from 'playwright';
import { logger } from '../utils/logger';
import { dismissModals } from './anti-detect';

const SEARCH_URL = 'https://www.irctc.co.in/nget/train-search';

// The page spells it "Sorry!!! Please Try again!!" and lists four reasons.
const ERROR_TEXT = /Sorry!*\s*please\s*try\s*again|tried opening the URL in (a )?new tab/i;

/** True when the current document is IRCTC's session-error screen. */
export async function isSessionErrorPage(page: Page): Promise<boolean> {
    const text = await page
        .evaluate(() => (document.body?.innerText || '').slice(0, 6000))
        .catch(() => '');
    return ERROR_TEXT.test(text);
}

/**
 * Log session error and prevent automatic reload so user doesn't lose visibility.
 */
export async function reopenSearchPage(page: Page): Promise<boolean> {
    logger.warn('SESSION', '⚠️ IRCTC showed its "Please Try again" / session error screen.');
    logger.info('SESSION', 'ℹ️ Automatic page reload prevented so you can inspect the screen or resume manually.');
    return false;
}

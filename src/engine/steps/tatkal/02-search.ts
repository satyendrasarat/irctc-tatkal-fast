// ══════════════════════════════════════════════════════════════
//  STEP 2 — SEARCH TRAINS
// ══════════════════════════════════════════════════════════════

import { Page } from 'playwright';
import { AppConfig } from '../../../config/config-schema';
import { humanSleep, sleep, dismissModals } from '../../anti-detect';
import { normalizeQuota } from '../../../config/quota';
import { ensureQuota, readQuotaLabel } from '../../quota-control';
import { isSessionErrorPage, reopenSearchPage } from '../../session-guard';
import { logger } from '../../../utils/logger';

/** How long to wait for the result page after submitting the search. */
const TRAIN_LIST_TIMEOUT_MS = 30000;

/** True once IRCTC has actually rendered the train results. */
async function trainListReady(page: Page): Promise<boolean> {
    if (/\/booking\/train-list/i.test(page.url())) return true;
    return page
        .locator('app-train-avl-enq, .train-avl-main, .train-list')
        .first()
        .isVisible()
        .catch(() => false);
}

/** Clear overlays, blurs active inputs, and fires a STRICT SINGLE search click (prevents IRCTC double-click error 500) */
async function triggerSearchClick(page: Page): Promise<boolean> {
    // 1. Blur any active element to commit any pending input
    await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
        }
        // Hide intrusive overlays (ads, AskDisha chatbot icon, open datepicker)
        const toHide = document.querySelectorAll(
            '#corover-disha-icon, #corover-chat-frame, .adsbygoogle, ins.adsbygoogle, ' +
            '.ui-datepicker, .p-datepicker, .ui-autocomplete-panel, .p-autocomplete-panel'
        );
        toHide.forEach(el => { (el as HTMLElement).style.display = 'none'; });
    }).catch(() => {});

    // 2. Playwright native click on visible search button (EXACTLY ONCE)
    const searchBtnSelector = 'button.search_btn, button.train_Search, button[type="submit"]:has-text("Search"), button:has-text("Search Trains"), button:has-text("Find Trains")';
    const targetBtn = page.locator(searchBtnSelector).filter({ hasText: /search|find/i }).first();

    if (await targetBtn.isVisible().catch(() => false)) {
        await targetBtn.scrollIntoViewIfNeeded().catch(() => {});
        try {
            await targetBtn.click({ force: true, timeout: 2000 });
            return true; // Return immediately — DO NOT execute secondary DOM click!
        } catch {
            // Only fall through if Playwright click threw an exception
        }
    }

    // 3. Fallback: single direct DOM click or form submit
    return await page.evaluate(() => {
        const btn = (document.querySelector('button.search_btn, button.train_Search, button[type="submit"]') ||
            Array.from(document.querySelectorAll('button')).find(b => /search\s*(trains)?|find\s*trains/i.test(b.textContent || ''))) as HTMLElement | null;
        if (btn && (btn.offsetWidth > 0 || btn.offsetHeight > 0)) {
            btn.click();
            return true;
        }
        const form = document.querySelector('form') as HTMLFormElement | null;
        if (form) {
            form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
            return true;
        }
        return false;
    }).catch(() => false);
}

/**
 * Wait for train results with active stall recovery.
 * If no navigation or spinner is detected after 2.5s, it re-triggers the click
 * instead of hanging passively for 30s.
 */
async function waitForTrainList(page: Page): Promise<void> {
    const deadline = Date.now() + TRAIN_LIST_TIMEOUT_MS;
    let lastTriggerTime = Date.now();
    let retriggerCount = 0;

    while (Date.now() < deadline) {
        if (await trainListReady(page)) {
            logger.step('SEARCH', '✅ Navigated to train list!');
            return;
        }

        if (await isSessionErrorPage(page)) {
            logger.error(
                'SEARCH',
                'IRCTC replaced the page with its "Please Try again" screen ' +
                '(duplicate search, idle tab, or session lost).'
            );
            await reopenSearchPage(page);
            throw new Error('IRCTC session error during Search — re-run Step 0, then Steps 1–3');
        }

        // Check if IRCTC surfaced an on-page validation/form error
        const errMsg = await page.evaluate(() => {
            const errEl = document.querySelector('.ui-messages-error, .p-messages-error, .ui-toast-message-content, .p-toast-message-content, .ui-dialog-content');
            if (errEl && (errEl as HTMLElement).offsetParent !== null) {
                return (errEl.textContent || '').trim();
            }
            return '';
        }).catch(() => '');

        if (errMsg) {
            logger.error('SEARCH', `❌ IRCTC displayed error message: "${errMsg}"`);
            throw new Error(`IRCTC search rejected: ${errMsg}`);
        }

        // Check if an AJAX query or loading spinner is currently active
        const isBusy = await page.evaluate(() => {
            const spinners = document.querySelectorAll('.loading, app-loading, .progress-spinner, p-progressspinner, .progress-bar, div.overlay');
            return Array.from(spinners).some(s => (s as HTMLElement).offsetParent !== null || s.getClientRects().length > 0);
        }).catch(() => false);

        // If no spinner is visible, not yet navigated, and 6s passed: safe re-trigger
        if (!isBusy && Date.now() - lastTriggerTime > 6000 && retriggerCount < 2) {
            retriggerCount++;
            logger.warn('SEARCH', `⚠️ No navigation or loading spinner detected after 6s (attempt ${retriggerCount}/2) — re-triggering search click...`);
            await triggerSearchClick(page);
            lastTriggerTime = Date.now();
        }

        await sleep(350);
    }

    logger.error('SEARCH', `❌ Search did not open the train list within ${TRAIN_LIST_TIMEOUT_MS / 1000}s (still at ${page.url()})`);
    throw new Error(`Search did not open the train list — stuck at ${page.url()}`);
}

export async function stepSearch(page: Page, config: AppConfig): Promise<void> {
    const quota = normalizeQuota(config.journey.quota);
    logger.step('SEARCH', `Clicking Search Trains... (${quota} quota)`);

    // A late welcome/language dialog would swallow the click.
    await dismissModals(page, 1000);

    // Close the "Explore the beta version" banner if present
    await page.evaluate(() => {
        const btn = document.querySelector('button.close-btn') as HTMLElement | null;
        if (btn && btn.getClientRects().length > 0 && /[×✕x]/i.test((btn.textContent || '').trim() || 'x')) {
            btn.click();
        }
    }).catch(() => {});

    // Check if train list is already loaded from a previous search
    if (await trainListReady(page)) {
        logger.step('SEARCH', 'Train list already loaded — skipping duplicate search');
        return;
    }

    // Final quota guard: ensure search submission carries the configured quota
    let quotaVerified = await ensureQuota(page, config, 'SEARCH');
    if (!quotaVerified) {
        await dismissModals(page, 800);
        quotaVerified = await ensureQuota(page, config, 'SEARCH');
        if (!quotaVerified) {
            const actual = await readQuotaLabel(page);
            const msg = `CRITICAL: Quota is not "${config.journey.quota}" before search submission (dropdown shows "${actual || 'UNKNOWN'}")! Halting search to prevent booking wrong quota.`;
            logger.error('SEARCH', `❌ ${msg}`);
            throw new Error(msg);
        }
    }

    await humanSleep(150, config.humanize);

    // Pre-flight check: verify form is valid
    const formInvalidNotice = await page.evaluate(() => {
        const invalidFields = Array.from(document.querySelectorAll('form p-autocomplete.ng-invalid, form p-calendar.ng-invalid, form input.ng-invalid'));
        return invalidFields.map(f => f.getAttribute('formcontrolname') || f.id || 'unknown').join(', ');
    }).catch(() => '');
    if (formInvalidNotice) {
        logger.warn('SEARCH', `⚠️ Journey form fields flagged invalid before search: [${formInvalidNotice}] — committing inputs`);
        await page.evaluate(() => {
            document.querySelectorAll('form input').forEach(inp => {
                inp.dispatchEvent(new Event('input', { bubbles: true }));
                inp.dispatchEvent(new Event('change', { bubbles: true }));
                inp.dispatchEvent(new Event('blur', { bubbles: true }));
            });
        }).catch(() => {});
    }

    // Trigger search submission
    logger.step('SEARCH', `Triggering Search Trains button click...`);
    await triggerSearchClick(page);

    // Wait for train list with active recovery
    await waitForTrainList(page);
}

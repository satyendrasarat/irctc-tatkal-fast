// ══════════════════════════════════════════════════════════════
//  STEP 3 — BOOK NOW (Find target train and click Book Now)
//  Ensures the card's date + class match config.json, closes
//  blocking prompts, and handles IRCTC's confirmation dialogs.
// ══════════════════════════════════════════════════════════════

import { Page, Locator, Response, Request } from 'playwright';
import * as fs from 'fs';
import * as path from 'path';
import { AppConfig } from '../../../config/config-schema';
import { CSS } from '../../selectors';
import { humanSleep, waitForElement, sleep } from '../../anti-detect';
import { isSessionErrorPage, reopenSearchPage } from '../../session-guard';
import { stepFillForm } from './01-fill-form';
import { stepSearch } from './02-search';
import { logger } from '../../../utils/logger';
import { availabilityStore, AvailabilityStatus, parseAvailability } from '../../availability-store';
import { getTrainInfo } from '../../../data/lookup';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DEBUG_CARD_FILE = 'booknow-card.html';

/**
 * Extract live seat availability from the selected class/date card in IRCTC.
 * Reads tags like .REGRET, .AVAILABLE, .WL, .TQWL and text like "NOT AVAILABLE", "AVAILABLE 0042", "WL8", "TQWL 5".
 */
async function extractSeatAvailability(
    row: Locator,
    day?: string,
    month?: string
): Promise<{ rawText: string; status: AvailabilityStatus }> {
    const raw = await row.evaluate((el, targetDate) => {
        const norm = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').trim();

        // 1. Check selected-class or pre-avl cell
        const selectedCell = el.querySelector('.selected-class, .pre-avl.selected, .pre-avl.highlight, [class*="selected-class"]');
        let text = '';
        if (selectedCell) {
            const avlDiv = selectedCell.querySelector('.REGRET, .AVAILABLE, .WL, .TQWL, .CURR_AVBL, [class*="col-xs-12"]') || selectedCell;
            text = norm(avlDiv.textContent);
        }

        // 2. If target day & month provided, check the cell for that date directly
        if (!text && targetDate?.day && targetDate?.month) {
            const reA = new RegExp(`(^|\\D)${targetDate.day}\\D{0,4}${targetDate.month}`, 'i');
            const reB = new RegExp(`${targetDate.month}\\D{0,4}${targetDate.day}(\\D|$)`, 'i');
            const boxes = [...el.querySelectorAll('.pre-avl, [class*="avl-box"], td.link')];
            const targetBox = boxes.find(b => {
                const t = norm(b.textContent);
                return reA.test(t) || reB.test(t);
            });
            if (targetBox) {
                const avlDiv = targetBox.querySelector('.REGRET, .AVAILABLE, .WL, .TQWL, .CURR_AVBL, [class*="col-xs-12"]') || targetBox;
                text = norm(avlDiv.textContent);
            }
        }

        // 3. Fallback: search in any td with pre-avl or status classes
        if (!text) {
            const anyAvl = el.querySelector('td .pre-avl strong, td .REGRET, td .AVAILABLE, td .WL, td .TQWL');
            if (anyAvl) text = norm(anyAvl.textContent);
        }

        // 4. Fallback: search across all child cells in table
        if (!text) {
            const cells = [...el.querySelectorAll('td, div, span')];
            for (const cell of cells) {
                const t = norm(cell.textContent);
                if (/(?:WL|TQWL|GNWL|RAC|AVAILABLE|CURR_AVBL|NOT\s*AVAILABLE|REGRET)\s*[-0-9]*/i.test(t) && t.length < 50) {
                    text = t;
                    break;
                }
            }
        }

        // 5. Fallback: regex search on card outer text
        if (!text) {
            const outer = norm(el.textContent);
            const m = outer.match(/(NOT\s*AVAILABLE|REGRET|CURR_AVBL[-–\s]*\d*|AVAILABLE[-–\s]*\d*|AVBL[-–\s]*\d*|(?:TQWL|GNWL|RLWL|RSWL|PQWL|WL|RAC)[-–\s#]*\d*(?:\/(?:WL|RAC)?[-–\s#]*\d*)?|WAIT(?:ING)?\s*LIST[-–\s#]*\d*|TRAIN\s*CANCELLED)/i);
            if (m) text = m[0];
        }

        return text || 'UNKNOWN';
    }, { day, month }).catch(() => 'UNKNOWN');

    const parsed = parseAvailability(raw);
    return { rawText: parsed.cleanText || raw, status: parsed.status };
}

/**
 * Save the train card markup when the booking flow stalls. IRCTC changes its
 * card markup now and then; without a sample we can only guess at selectors.
 */
async function dumpCard(row: Locator | null, reason: string): Promise<void> {
    try {
        const html = row
            ? await row.first().evaluate(el => (el as HTMLElement).outerHTML).catch(() => '')
            : '';
        if (!html) return;
        fs.mkdirSync(path.dirname(path.resolve(DEBUG_CARD_FILE)), { recursive: true });
        fs.writeFileSync(
            DEBUG_CARD_FILE,
            `<!-- ${reason} @ ${new Date().toISOString()} -->\n${html}`
        );
        logger.warn('BOOK-NOW', `Saved train card markup to ${DEBUG_CARD_FILE} for selector debugging`);
    } catch {
        // Debug output must never break the pipeline.
    }
}

/** "20/11/2026" → { day: "20", month: "Nov" } (IRCTC card shows "Fri, 20 Nov"). */
function journeyDayMonth(date: string): { day: string; month: string } | null {
    const m = (date || '').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (!m) return null;
    const day = Number(m[1]);
    const month = Number(m[2]);
    if (day < 1 || day > 31 || month < 1 || month > 12) return null;
    return { day: String(day), month: MONTHS[month - 1] };
}

/**
 * Close IRCTC's anonymous login prompt if it is covering the page. This prompt
 * auto-opens after ~15s for logged-out sessions and blocks every click.
 */
async function closeLoginPrompt(page: Page): Promise<boolean> {
    return page.evaluate(() => {
        const btn = document.querySelector('app-login .loginCloseBtn') as HTMLElement | null;
        if (btn && btn.getClientRects().length > 0) {
            btn.click();
            return true;
        }
        return false;
    }).catch(() => false);
}

/** Text of visible dialogs / prompts (login dialog excluded). */
async function visiblePromptTexts(page: Page): Promise<string[]> {
    return page.evaluate(() => {
        const visible = (el: Element) => (el as HTMLElement).getClientRects().length > 0;
        // PrimeNG dialogs plus IRCTC's toast/snackbar messages — a failed booking
        // usually explains itself in a toast rather than a dialog.
        const dialogs = document.querySelectorAll(
            'p-dialog, [role="dialog"], .ui-dialog, .modal, p-toast, .p-toast, ' +
            '.p-toast-message, .ui-toast-message, .toast, .snackbar, app-toast'
        );
        return [...dialogs]
            .filter(visible)
            .map(el => ((el as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim())
            .filter(t => t.length > 3 &&
                !/^login\b/i.test(t) &&
                !/user\s*id|password|captcha|otp/i.test(t));
    }).catch(() => []);
}

/** Handle a "continue / waitlist / are you sure" prompt if one is visible. */
async function handleConfirmPrompt(
    page: Page,
    bookingChoice: 'WAITLIST_OK' | 'AVAILABLE_ONLY' = 'WAITLIST_OK'
): Promise<{ text: string; action: 'accepted' | 'declined_wl' | 'none' }> {
    return page.evaluate((choice) => {
        const visible = (el: Element) => (el as HTMLElement).getClientRects().length > 0;
        const dialogs = [...document.querySelectorAll('p-dialog, [role="dialog"], .ui-dialog, .modal')].filter(visible);

        const label = (b: HTMLElement) =>
            ((b.textContent || (b as HTMLInputElement).value || '') as string).trim();

        for (const d of dialogs) {
            const text = ((d as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim();
            if (!text || /user\s*id|password|captcha|otp/i.test(text)) continue;

            const isWaitlistPrompt = /(waiting\s*list|waitlist|\bwl\b|\brac\b)/i.test(text);
            const buttons = [...d.querySelectorAll('button, a, input[type="button"], input[type="submit"]')] as HTMLElement[];

            // If user selected AVAILABLE_ONLY and this is a waitlist prompt, DECLINE IT and halt!
            if (isWaitlistPrompt && choice === 'AVAILABLE_ONLY') {
                const cancelBtn = buttons.find(b => /^(no|cancel|close|back|reject)$/i.test(label(b)));
                if (cancelBtn) cancelBtn.click();
                return { text: text.slice(0, 200), action: 'declined_wl' as const };
            }

            const btn = buttons.find(b => /^(ok|okay|yes|continue|proceed|confirm|accept|i\s*agree)$/i.test(label(b)));
            if (!btn) continue;

            // A "Continue?" style prompt is always answered yes. For any other
            // dialog (e.g. an informational notice) only dismiss it when there
            // is no Cancel/No button — never guess on a real choice.
            const confirmish = /(continue|proceed|confirm|waiting\s*list|waitlist|do you want|are you sure|accept|book\s*now)/i.test(text);
            const hasDecline = buttons.some(b => /^(no|cancel|close|back)$/i.test(label(b)));
            if (!confirmish && hasDecline) continue;

            btn.click();
            return { text: text.slice(0, 200), action: 'accepted' as const };
        }
        return { text: '', action: 'none' as const };
    }, bookingChoice).catch(() => ({ text: '', action: 'none' as const }));
}

/** Click the class tab on the train card when it is not already active. */
async function selectClassTab(row: Locator, classCode: string, forceClick: boolean = false): Promise<string> {
    return row.evaluate((el, { code, forceClick }) => {
        const norm = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').trim();
        const codeRe = new RegExp(`\\(${code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)`, 'i');
        const visible = (n: Element) => (n as HTMLElement).getClientRects().length > 0;

        const isActive = (n: Element | null): boolean => {
            let cur: Element | null = n;
            for (let i = 0; i < 4 && cur; i++, cur = cur.parentElement) {
                if (/(^|\s)(active|selected|selected-class|ui-state-active)(\s|$)/.test(cur.getAttribute('class') || '')) return true;
            }
            return false;
        };

        // Deepest node first: a click there bubbles to whatever ancestor owns
        // the Angular handler (tab handlers sit on either the <a> or the <li>).
        const depth = (n: Element): number => {
            let d = 0;
            for (let c: Element | null = n; c; c = c.parentElement) d++;
            return d;
        };

        const nodes = [...el.querySelectorAll('a, li, button, span, div')]
            .filter(n => visible(n))
            .filter(n => {
                const t = norm((n as HTMLElement).textContent);
                return t.length > 0 && t.length < 40 && !norm((n as HTMLElement).innerText).includes('\n');
            })
            .sort((a, b) =>
                norm((a as HTMLElement).textContent).length - norm((b as HTMLElement).textContent).length ||
                depth(b) - depth(a)
            );

        // Preferred: the full label, e.g. "AC 3 Tier (3A)". Some builds only
        // render the bare code ("3A"), so fall back to an exact-code match.
        const bareRe = new RegExp(`^${code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
        const candidates = nodes.filter(n => codeRe.test(norm((n as HTMLElement).textContent)));
        if (!candidates.length) {
            candidates.push(...nodes.filter(n => bareRe.test(norm((n as HTMLElement).textContent))));
        }

        const target = candidates[0] as HTMLElement | undefined;
        if (!target) return '';

        const label = norm(target.textContent);
        const cellBox = target.closest('.pre-avl, td, div');
        const refreshBtn = (cellBox?.querySelector('.link, .fa-repeat') || null) as HTMLElement | null;
        const hasRefresh = Boolean(refreshBtn || /refresh/i.test(cellBox?.textContent || ''));

        // If already selected, not forcing, and not showing "Refresh", skip click
        if (!forceClick && !hasRefresh && isActive(target)) return `${label} (already selected)`;

        const clickable = refreshBtn || (target.closest('a, button, li, [class*="nav"]') || target) as HTMLElement;
        clickable.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }));
        clickable.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window }));
        clickable.click();
        return `${label} (${hasRefresh || forceClick ? 'refreshed' : 'selected'})`;
    }, { code: classCode, forceClick }).catch(() => '');
}

/** Select the journey date on the train card (e.g. "Sat, 21 Nov"). */
async function selectDateCell(row: Locator, day: string, month: string): Promise<string> {
    // 1. Direct Playwright locator click on .pre-avl or td.link
    const dateCellLocator = row.locator('.pre-avl, td.link').filter({ hasText: new RegExp(`${day}\\s*${month}`, 'i') }).first();
    if (await dateCellLocator.count().catch(() => 0)) {
        await dateCellLocator.scrollIntoViewIfNeeded().catch(() => {});
        await dateCellLocator.click({ timeout: 3000, force: true }).catch(() => {});
    }

    // 2. DOM evaluate to ensure Angular click handler executes and highlights the cell
    return row.evaluate((el, { day, month }) => {
        const norm = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').trim();
        const visible = (n: Element) => (n as HTMLElement).getClientRects().length > 0;

        const isActive = (n: Element | null): boolean => {
            let cur: Element | null = n;
            for (let i = 0; i < 4 && cur; i++, cur = cur.parentElement) {
                if (/(^|\s)(active|selected|selected-class|ui-state-active|highlight)(\s|$)/.test(cur.getAttribute('class') || '')) return true;
            }
            return false;
        };

        // "20 Nov" or "Nov 20" (also "20-Nov", "20 November")
        const reA = new RegExp(`(^|\\D)${day}\\D{0,4}${month}`, 'i');
        const reB = new RegExp(`${month}\\D{0,4}${day}(\\D|$)`, 'i');

        // Target ONLY cells in the availability table/list below the tabs, NEVER the top train header!
        const candidateBoxes = [...el.querySelectorAll('.pre-avl, [class*="avl-box"], td.link, table td')]
            .filter(visible)
            .filter(n => {
                if (n.closest('.white-back, .train-heading, .time')) return false;
                return true;
            });

        // Find the box that matches the target date
        let targetBox = candidateBoxes.find(b => {
            const t = norm(b.textContent);
            return reA.test(t) || reB.test(t);
        });

        // Fallback: if no date string matched, but there is a .pre-avl containing AVAILABLE/WL/RAC
        if (!targetBox) {
            targetBox = candidateBoxes.find(b => {
                const t = norm(b.textContent);
                return /(?:AVAILABLE|WL|RAC|CURR_AVBL|NOT\s*AVAILABLE)/i.test(t);
            });
        }

        // If still not found, take the first visible .pre-avl
        if (!targetBox) {
            targetBox = candidateBoxes.find(b => b.classList.contains('pre-avl'));
        }

        if (!targetBox) return '';

        // Get the clickable element: prefer .pre-avl itself or td.link
        const clickable = (targetBox.classList.contains('pre-avl')
            ? targetBox
            : targetBox.querySelector('.pre-avl') || targetBox) as HTMLElement;

        const label = norm(clickable.textContent).slice(0, 40);

        // Check if Book Now is already enabled and cell is active
        const buttons = [...el.querySelectorAll('button')];
        const bookBtn = buttons.find(b => /book\s*now/i.test(b.textContent || '')) || el.querySelector('button.train_Search');
        const isAlreadyEnabled = bookBtn && !bookBtn.classList.contains('disable-book');
        if (isAlreadyEnabled && isActive(clickable)) {
            return `${label} (already selected)`;
        }

        // Scroll and dispatch full native click sequence + direct .click()
        clickable.scrollIntoView({ block: 'nearest' });
        clickable.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }));
        clickable.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window }));
        clickable.click();

        // Also click any strong/inner tag if present to ensure Angular event handler triggers
        const innerStrong = clickable.querySelector('strong, .AVAILABLE, [class*="col-"]');
        if (innerStrong) {
            (innerStrong as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
        }

        return `${label} (selected)`;
    }, { day, month }).catch(err => {
        return '';
    });
}

/**
 * Auto-dismiss confirmation modals (Station mismatch, Dynamic fare, Senior citizen, Train alerts).
 * Clicks buttons with text "Yes", "OK", "Proceed", "Confirm", or "Accept".
 */
export async function dismissConfirmPopups(page: Page): Promise<string> {
    return page.evaluate(() => {
        const visible = (el: Element) => (el as HTMLElement).getClientRects().length > 0;
        const dialogs = [...document.querySelectorAll('p-dialog, [role="dialog"], .ui-dialog, .modal, p-confirmdialog, .cdk-overlay-pane')].filter(visible);
        for (const d of dialogs) {
            const text = ((d as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim();
            if (/user\s*id|password|captcha|enter\s*otp/i.test(text)) continue;

            const buttons = [...d.querySelectorAll('button, a, input[type="button"], input[type="submit"]')].filter(visible) as HTMLElement[];
            for (const b of buttons) {
                const label = ((b.textContent || (b as HTMLInputElement).value || '') as string).trim().toLowerCase();
                if (label === 'yes' || label === 'ok' || label === 'okay' || label === 'proceed' || label === 'confirm' || label === 'accept' || label === 'i agree') {
                    b.click();
                    return text.slice(0, 100);
                }
            }
        }

        // Global fallback: click any visible button with exact text 'Yes'
        const allBtns = [...document.querySelectorAll('button, a.ui-button')].filter(visible) as HTMLElement[];
        for (const b of allBtns) {
            const label = ((b.textContent || (b as HTMLInputElement).value || '') as string).trim();
            if (label === 'Yes' || label === 'yes') {
                b.click();
                return 'Yes clicked';
            }
        }
        return '';
    }).catch(() => '');
}

/**
 * Dismiss IRCTC's "Unable to Process Request" or PrimeNG error toast popups.
 */
export async function dismissErrorToasts(page: Page): Promise<boolean> {
    return page.evaluate(() => {
        const closeSelectors = [
            '.p-toast-icon-close',
            '.p-message-close',
            'button.p-toast-icon-close',
            '.ui-toast-icon-close',
            'a.ui-toast-close-icon',
            '.p-toast .p-toast-message .p-toast-icon-close',
            'button[aria-label="Close"]',
            '.alert .close',
            '.toast-close-button',
        ];
        let closed = false;
        for (const sel of closeSelectors) {
            const btns = document.querySelectorAll(sel);
            if (btns.length > 0) {
                btns.forEach(b => (b as HTMLElement).click());
                closed = true;
            }
        }
        // Also remove toast items from DOM so they do not block clicks or linger in prompts
        document.querySelectorAll('p-toastitem, .ui-toast-message, .p-toast-message, .ui-messages, p-messages').forEach(el => {
            el.remove();
            closed = true;
        });
        return closed;
    }).catch(() => false);
}

export async function stepBookNow(page: Page, config: AppConfig): Promise<void> {
    const target = config.train.number || config.train.name || 'first available';
    logger.step('BOOK-NOW', `Finding train ${target}...`);

    // A logged-out header means every Book Now button is inert (`disable-book`),
    // so report the real cause instead of "page did not navigate".
    const loggedOut = await page.evaluate(() => {
        const norm = (s: string) => (s || '').replace(/\s+/g, ' ').trim();
        return [...document.querySelectorAll('a, button')].some(
            el => /^login\s*\/?\s*register$/i.test(norm(el.textContent || '')) &&
                (el as HTMLElement).getClientRects().length > 0
        );
    }).catch(() => false);

    if (loggedOut) {
        logger.error('BOOK-NOW', '❌ Not signed in — the header shows "LOGIN / REGISTER". Run Step 0 first.');
        throw new Error('Not signed in (header shows "LOGIN / REGISTER") — run Step 0, then retry');
    }

    // IRCTC replaces the page with its "Please Try again" screen on refresh /
    // back / double click / idle, which wipes the search results. Recover and
    // re-run the search instead of reporting "train card not found".
    let recovered = false;
    if (await isSessionErrorPage(page)) {
        if (!(await reopenSearchPage(page))) return;
        recovered = true;
        logger.warn('BOOK-NOW', 'Re-running form fill + search after the session error screen');
        await stepFillForm(page, config);
        await stepSearch(page, config);
    } else if (page.url().includes('/train-search') && !page.url().includes('/train-list')) {
        // If still on the search page (Step 2 was skipped or blocked by timing), trigger it now
        logger.warn('BOOK-NOW', 'Still on search page — triggering Step 2 Search automatically...');
        await stepSearch(page, config);
        recovered = true;
    }

    // Fast check: if train list / cards already exist in DOM, proceed with 0ms delay!
    const cardsAlreadyPresent = await page.evaluate(() => Boolean(document.querySelector('app-train-avl-enq, .train-heading, .train-list'))).catch(() => false);
    if (!cardsAlreadyPresent) {
        // Fast polling wait (max 8s, 80ms interval) instead of hanging on Playwright waitForSelector
        const maxWaitMs = recovered ? 25000 : 8000;
        const deadline = Date.now() + maxWaitMs;
        while (Date.now() < deadline) {
            const ready = await page.evaluate(() => Boolean(document.querySelector('app-train-avl-enq, .train-heading, .train-list'))).catch(() => false);
            if (ready) break;
            await sleep(80);
        }
    }
    if (await isSessionErrorPage(page)) {
        logger.error(
            'BOOK-NOW',
            '❌ IRCTC served its session error page again — sign in manually, then re-run steps 1–3.'
        );
        throw new Error('IRCTC session error during Step 3 (Book Now)');
    }
    const isTurbo = config.timingProfile === 'OPTION_2_TURBO_10S';
    await humanSleep(isTurbo ? 50 : 200, config.humanize);

    const urlBefore = page.url();

    const dm = journeyDayMonth(config.journey.date);

    // IRCTC renders two responsive copies of every card; one is hidden. Click
    // the visible one — a forced click on the hidden copy does nothing at all.
    const clickBookNowFor = async (row: Locator, allowDisabled: boolean = false): Promise<boolean> => {
        await row.scrollIntoViewIfNeeded().catch(() => {});

        const clicked = await row.evaluate((el, force) => {
            const visible = (n: Element) => (n as HTMLElement).getClientRects().length > 0;
            const buttons = [...el.querySelectorAll('button, a')].filter(visible);
            const btn = buttons.find(b => /book\s*now/i.test((b.textContent || '').trim())) as HTMLElement | undefined;
            if (!btn) return false;

            const isDisabled = btn.classList.contains('disable-book');
            if (isDisabled && !force) return false;

            btn.scrollIntoView({ block: 'nearest' });
            btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }));
            btn.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window }));
            btn.click();
            return true;
        }, allowDisabled).catch(() => false);

        // ONLY fallback to Playwright click if DOM evaluate did not execute
        if (!clicked) {
            const pwBtn = row.locator('button, a').filter({ hasText: /book\s*now/i }).first();
            if (await pwBtn.count().catch(() => 0)) {
                await pwBtn.click({ timeout: 2500, force: true }).catch(() => {});
                return true;
            }
        }

        return clicked;
    };

    let row: Locator | null = null;

    // Fast-path: single DOM evaluation to find train index in <5ms instead of scanning every card over CDP
    if (config.train.number || config.train.name) {
        const trainInfo = getTrainInfo(target);
        const searchTerms = [
            target,
            trainInfo?.number,
            trainInfo?.name ? trainInfo.name.split(/\s+/)[0] : null
        ].filter(Boolean) as string[];

        const cardIndex = await page.evaluate((terms) => {
            const cards = [...document.querySelectorAll('app-train-avl-enq')];
            return cards.findIndex(c => {
                const text = (c.textContent || '').toUpperCase();
                return terms.some(t => text.includes(t.toUpperCase()));
            });
        }, searchTerms).catch(() => -1);

        if (cardIndex !== -1) {
            row = page.locator('app-train-avl-enq').nth(cardIndex);
        } else {
            for (const term of searchTerms) {
                const candidate = page.locator('app-train-avl-enq', { hasText: term }).first();
                if (await candidate.count().catch(() => 0)) {
                    row = candidate;
                    break;
                }
            }
        }
    }

    // Fallback: book the first card with a Book Now button
    if (!row && config.train.bookFirst) {
        logger.step('BOOK-NOW', 'Target train not found — booking first available');
        const firstRow = page.locator('app-train-avl-enq').first();
        if (await firstRow.count().catch(() => 0)) row = firstRow;
    }

    if (!row) {
        await dumpCard(page.locator(CSS.TRAIN_LIST_CONTAINER).first(), 'train card not found');
        const errMsg = `Train card not found for ${target} — manual intervention needed`;
        logger.error('BOOK-NOW', `❌ ${errMsg}`);
        throw new Error(errMsg);
    }

    // Only inspect dialogs if an overlay backdrop or modal is actually present in the DOM
    const hasOverlay = await page.evaluate(() => {
        return Boolean(document.querySelector('.cdk-overlay-backdrop, p-dialog, .modal.show, [class*="ui-dialog"]:not([style*="display: none"])'));
    }).catch(() => false);

    if (hasOverlay) {
        if (await closeLoginPrompt(page)) {
            logger.warn('BOOK-NOW', 'Login prompt was covering the train list — closed it');
            await humanSleep(isTurbo ? 80 : 500, config.humanize);
        }
        const beforePrompts = await visiblePromptTexts(page);
        if (beforePrompts.length) {
            logger.info('BOOK-NOW', `Visible prompt(s) before booking: ${beforePrompts.join(' | ')}`);
        }
    }

    // Track availability API in-flight state & token health so we never spam overlapping avlFarenquiry calls
    let avlEnqInFlight = false;
    let avlEnqGot200 = false;
    let tokenInvalidated = false;
    const onAvlReq = (r: Request) => {
        if (r.url().includes('avlFarenquiry')) {
            avlEnqInFlight = true;
            avlEnqGot200 = false;
        }
    };
    const onAvlRes = (r: Response) => {
        if (r.url().includes('avlFarenquiry')) {
            avlEnqInFlight = false;
            if (r.status() === 200) avlEnqGot200 = true;
        }
        if (r.status() === 401 && /irctc\.co\.in/i.test(r.url())) tokenInvalidated = true;
    };
    const onAvlFail = (r: Request) => {
        if (r.url().includes('avlFarenquiry')) avlEnqInFlight = false;
    };
    page.on('request', onAvlReq);
    page.on('response', onAvlRes);
    page.on('requestfailed', onAvlFail);

    let avail = { status: 'UNKNOWN' as AvailabilityStatus, rawText: '' };
    const bookingChoice = (config.journey.bookingChoice || 'WAITLIST_OK').toUpperCase() as 'WAITLIST_OK' | 'AVAILABLE_ONLY';
    const MAX_AVL_ATTEMPTS = 40;

    const checkBookDisabled = async () => row!
        .evaluate(el =>
            [...el.querySelectorAll('button')].some(
                b => /disable-book/.test(b.className) && /book now/i.test(b.textContent || '')
            )
        )
        .catch(() => false);

    try {
        // Make sure the card is on the date and class from config.json before clicking Book Now
        let selectorStalled = false;
        const tabRetryMs = isTurbo ? 60 : 400;

        if (config.journey.classCode) {
            let applied = '';
            for (let attempt = 0; attempt < 8 && !applied; attempt++) {
                applied = await selectClassTab(row, config.journey.classCode);
                if (!applied) await sleep(tabRetryMs);
            }
            if (applied) {
                logger.step('BOOK-NOW', `Class tab: ${applied}`);
                await humanSleep(isTurbo ? 80 : 900, config.humanize);
            } else {
                selectorStalled = true;
                logger.warn('BOOK-NOW', `Class tab for ${config.journey.classCode} not found on the card`);
            }
        }

        // Briefly allow initial class avlFarenquiry to settle (up to 1.5s) before hunting date cells
        if (avlEnqInFlight) {
            const settleEnd = Date.now() + 1500;
            while (avlEnqInFlight && Date.now() < settleEnd && !tokenInvalidated) {
                await sleep(100);
            }
        }

        if (dm) {
            let applied = '';
            for (let attempt = 0; attempt < 10 && !applied; attempt++) {
                applied = await selectDateCell(row, dm.day, dm.month);
                if (!applied) await sleep(tabRetryMs);
            }
            if (applied) {
                logger.step('BOOK-NOW', `Date cell: ${applied}`);
                await humanSleep(isTurbo ? 80 : 700, config.humanize);
            } else {
                selectorStalled = true;
                logger.warn('BOOK-NOW', `Date cell for ${dm.day} ${dm.month} not found on the card`);
            }
        }

        if (selectorStalled) await dumpCard(row, 'class/date selection incomplete');

        // ── Check and publish Seat Availability before clicking Book Now ──
        logger.step('BOOK-NOW', '🔍 Checking live seat availability on the train card…');
        avail = await extractSeatAvailability(row, dm?.day, dm?.month);

        // High Load & Availability retry loop (up to 40 attempts for peak Tatkal surge)
        for (let attempt = 1; attempt <= MAX_AVL_ATTEMPTS; attempt++) {
            if (tokenInvalidated || page.url().includes('/nget/error')) {
                throw new Error('IRCTC invalidated OAuth access token (HTTP 401) during availability check — please re-login.');
            }

            // If avlFarenquiry is actively in flight (e.g. peak 11 AM 12s-17s server queue), wait up to 12s
            // before firing another refresh so we don't stack 4-5 concurrent requests onto one OAuth token.
            // Fast HTTP 511 responses still clear avlEnqInFlight immediately (~1.5s).
            if (avlEnqInFlight) {
                const inflightEnd = Date.now() + 12000;
                while (avlEnqInFlight && Date.now() < inflightEnd && !tokenInvalidated) {
                    await sleep(100);
                }
                if (tokenInvalidated || page.url().includes('/nget/error')) {
                    throw new Error('IRCTC invalidated OAuth access token (HTTP 401) during availability check — please re-login.');
                }
                if (avlEnqGot200) {
                    await sleep(120);
                    avail = await extractSeatAvailability(row, dm?.day, dm?.month);
                }
            }

            for (let i = 0; i < 4 && (avail.status === 'UNKNOWN' || !avail.rawText || avail.rawText === 'UNKNOWN'); i++) {
                await sleep(250);
                avail = await extractSeatAvailability(row, dm?.day, dm?.month);
            }

            let isBookDisabled = await checkBookDisabled();
            const hasHighLoadMsg = await page.evaluate(() => {
                const body = (document.body.innerText || '').toLowerCase();
                return body.includes('high load') || body.includes('please retry') || body.includes('50074') || body.includes('unable to process');
            }).catch(() => false);

            // If seats are confirmed or waitlisted, and Book Now button is enabled, we are good to go!
            if ((avail.status === 'AVAILABLE' || avail.status === 'WAITLIST') && !isBookDisabled) {
                break;
            }

            // If availability text exists but Book Now is still disabled, ensure date cell is highlighted
            if ((avail.status === 'AVAILABLE' || avail.status === 'WAITLIST') && isBookDisabled) {
                if (dm) await selectDateCell(row, dm.day, dm.month).catch(() => '');
                await sleep(300);
                isBookDisabled = await checkBookDisabled();
                if (!isBookDisabled) break;
            }

            // Only exit early on NOT_AVAILABLE if the Book Now button is NOT in a temporary disabled state
            if (avail.status === 'NOT_AVAILABLE' && !isBookDisabled) {
                break;
            }

            // If High Load (HTTP 511) or unpopulated availability (card showing Refresh)
            if (hasHighLoadMsg || isBookDisabled || avail.status === 'UNKNOWN' || !avail.rawText) {
                if (attempt < MAX_AVL_ATTEMPTS) {
                    logger.warn('BOOK-NOW', `⚠️ IRCTC High Load (HTTP 511) / Availability pending (attempt ${attempt}/${MAX_AVL_ATTEMPTS}) — re-triggering class Refresh…`);
                    await dismissErrorToasts(page);
                    await sleep(1200);

                    // Re-check if a late HTTP 200 just rendered seats while sleeping 1.2s (avoid redundant extra refresh)
                    if (avlEnqGot200) {
                        avail = await extractSeatAvailability(row, dm?.day, dm?.month);
                        const disabledNow = await checkBookDisabled();
                        if ((avail.status === 'AVAILABLE' || avail.status === 'WAITLIST') && !disabledNow) {
                            break;
                        }
                    }

                    // 1. First priority: click the Refresh button on the selected class box (e.g. "Refresh ↻")
                    const refreshed = await row.evaluate(el => {
                        const refreshBtn = el.querySelector('.pre-avl.selected-class .fa-repeat, .pre-avl.selected-class .link, .pre-avl.selected-class') as HTMLElement | null;
                        if (refreshBtn) {
                            refreshBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }));
                            refreshBtn.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window }));
                            refreshBtn.click();
                            return true;
                        }
                        return false;
                    }).catch(() => false);

                    // 2. If no direct refresh button on the selected class, re-select user's configured class tab
                    if (!refreshed && config.journey.classCode) {
                        await selectClassTab(row, config.journey.classCode, true).catch(() => '');
                    }

                    // 3. Re-select date cell if rendered
                    if (dm) await selectDateCell(row, dm.day, dm.month).catch(() => '');
                    avail = await extractSeatAvailability(row, dm?.day, dm?.month);
                    continue;
                }
            }

            if (avail.status !== 'UNKNOWN' && !isBookDisabled) break;

            if (attempt < MAX_AVL_ATTEMPTS) {
                logger.warn('BOOK-NOW', `⚠️ Availability enquiry pending (attempt ${attempt}/${MAX_AVL_ATTEMPTS}) — re-triggering class tab…`);
                await dismissErrorToasts(page);
                await sleep(1200);
                if (config.journey.classCode) await selectClassTab(row, config.journey.classCode, true).catch(() => '');
                if (dm) await selectDateCell(row, dm.day, dm.month).catch(() => '');
                avail = await extractSeatAvailability(row, dm?.day, dm?.month);
            }
        }
    } finally {
        page.off('request', onAvlReq);
        page.off('response', onAvlRes);
        page.off('requestfailed', onAvlFail);
    }

    const finalDisabled = await checkBookDisabled();
    if (finalDisabled && (avail.status === 'UNKNOWN' || !avail.rawText)) {
        logger.warn('BOOK-NOW', '⚠️ IRCTC availability did not load after all refresh attempts (server high load / HTTP 511).');
    }

    logger.info('BOOK-NOW', `🎫 Live Seat Availability detected: "${avail.rawText}" [Status: ${avail.status}] | Preference: ${bookingChoice}`);

    // Update global store immediately so UI displays live status
    availabilityStore.set({
        status: avail.status,
        text: avail.rawText,
        train: target,
        classCode: config.journey.classCode,
        date: config.journey.date,
        timestamp: Date.now(),
        choice: bookingChoice,
        proceeded: false,
    });

    // Rule 1: If status is explicitly NOT AVAILABLE / REGRET / CANCELLED → Stop then and there!
    if (avail.status === 'NOT_AVAILABLE') {
        const errMsg = `Seats NOT AVAILABLE for Train ${target} (${config.journey.classCode}) on ${config.journey.date}. Halting booking.`;
        logger.error('BOOK-NOW', `❌ ${errMsg}`);
        await dumpCard(row, 'seats not available');
        availabilityStore.set({
            status: 'NOT_AVAILABLE',
            text: avail.rawText,
            train: target,
            classCode: config.journey.classCode,
            date: config.journey.date,
            timestamp: Date.now(),
            choice: bookingChoice,
            proceeded: false,
            reason: errMsg,
        });
        throw new Error(errMsg);
    }

    // If still disabled due to persistent 511 load shedding
    if (finalDisabled && avail.status === 'UNKNOWN') {
        if (bookingChoice === 'WAITLIST_OK') {
            logger.warn('BOOK-NOW', `⚠️ IRCTC availability returned High Load (HTTP 511), but preference is "Waitlist OK" — force-clicking Book Now rather than halting!`);
            avail.status = 'WAITLIST';
            avail.rawText = avail.rawText || 'HIGH_LOAD_WAITLIST_BYPASS';
        } else {
            const errMsg = `IRCTC servers are experiencing severe High Load (HTTP 511). Availability enquiry did not complete after ${MAX_AVL_ATTEMPTS} refresh attempts. Please re-run Step 3 or click Book Now directly in Chrome.`;
            logger.error('BOOK-NOW', `❌ ${errMsg}`);
            await dumpCard(row, 'high-load-timeout');
            throw new Error(errMsg);
        }
    }

    // Rule 2: If status is WAITLIST → check user choice (Waitlist OK vs Only Available)
    if (avail.status === 'WAITLIST') {
        if (bookingChoice === 'AVAILABLE_ONLY') {
            const errMsg = `Train ${target} is on Waitlist ("${avail.rawText}"), but preference is set to "Only Available". Halting booking.`;
            logger.error('BOOK-NOW', `🚫 ${errMsg}`);
            availabilityStore.set({
                status: 'WAITLIST',
                text: avail.rawText,
                train: target,
                classCode: config.journey.classCode,
                date: config.journey.date,
                timestamp: Date.now(),
                choice: bookingChoice,
                proceeded: false,
                reason: errMsg,
            });
            throw new Error(errMsg);
        }
        logger.step('BOOK-NOW', `⚠️ Train ${target} is on Waitlist ("${avail.rawText}") — Preference allows "Waitlist OK". Proceeding to click Book Now…`);
    }

    // Rule 3: If status is UNKNOWN and user wants ONLY AVAILABLE → Safety Halt!
    if (avail.status === 'UNKNOWN' && bookingChoice === 'AVAILABLE_ONLY') {
        const errMsg = `Could not verify confirmed available seats for Train ${target} (detected: "${avail.rawText}"). Stopping booking because choice is "Only Available".`;
        logger.error('BOOK-NOW', `🚫 ${errMsg}`);
        availabilityStore.set({
            status: 'UNKNOWN',
            text: avail.rawText,
            train: target,
            classCode: config.journey.classCode,
            date: config.journey.date,
            timestamp: Date.now(),
            choice: bookingChoice,
            proceeded: false,
            reason: errMsg,
        });
        throw new Error(errMsg);
    }

    if (avail.status === 'AVAILABLE') {
        logger.step('BOOK-NOW', `✅ Train ${target} has CONFIRMED seats available ("${avail.rawText}"). Proceeding to click Book Now…`);
    }

    // Mark as proceeding in store
    availabilityStore.set({
        status: avail.status,
        text: avail.rawText,
        train: target,
        classCode: config.journey.classCode,
        date: config.journey.date,
        timestamp: Date.now(),
        choice: bookingChoice,
        proceeded: true,
    });

    // Watch for a popup (IRCTC occasionally opens the passenger page in a tab).
    const ctx = page.context();
    let popup: Page | null = null;
    const onPage = (p: Page) => {
        const u = p.url() || '';
        if (!popup && !u.startsWith('chrome://') && !u.startsWith('devtools://')) {
            popup = p;
        }
    };
    ctx.on('page', onPage);

    // A native confirm() ("continue with waiting list?") blocks navigation and
    // Playwright would otherwise dismiss it — i.e. cancel the booking.
    let nativeAccepted = '';
    const onDialog = (d: { type: () => string; message: () => string; accept: () => Promise<void> }) => {
        const msg = d.message().replace(/\s+/g, ' ').trim().slice(0, 160);
        nativeAccepted = msg;
        logger.step('BOOK-NOW', `Accepting browser dialog (${d.type()}): "${msg}"`);
        d.accept().catch(() => {});
    };
    page.on('dialog', onDialog);

    // Record rejected/failed booking calls AND enforce single in-flight boardingStationEnq guard
    // (Prevents concurrent Book Now clicks from invalidating IRCTC's OAuth session token)
    const netErrors: string[] = [];
    let boardingEnqInFlight = false;
    let boardingEnqTokenDead = false;

    const onRequest = (r: Request) => {
        if (r.url().includes('boardingStationEnq')) {
            boardingEnqInFlight = true;
        }
    };
    const onResponse = (r: Response) => {
        const u = r.url();
        if (u.includes('boardingStationEnq')) {
            boardingEnqInFlight = false;
        }
        if (r.status() === 401 && /irctc\.co\.in/i.test(u)) {
            boardingEnqTokenDead = true;
        }
        if (r.status() >= 400 && /irctc\.co\.in/i.test(u)) {
            netErrors.push(`${r.status()} ${r.request().method()} ${u.slice(0, 140)}`);
        }
    };
    const onRequestFailed = (r: Request) => {
        const u = r.url();
        if (u.includes('boardingStationEnq')) {
            boardingEnqInFlight = false;
        }
        const f = r.failure();
        netErrors.push(`FAILED ${r.method()} ${u.slice(0, 140)} ${f?.errorText || ''}`.trim());
    };
    page.on('request', onRequest);
    page.on('response', onResponse);
    page.on('requestfailed', onRequestFailed);

    logger.step('BOOK-NOW', '✅ Entering Book Now booking loop…');

    // Multi-pass surge booking loop (up to 90 seconds for peak Tatkal surge)
    const deadline = Date.now() + 90000;
    let navigated = false;
    let accepted = '';
    let loopAttempt = 0;

    try {
        while (Date.now() < deadline) {
            loopAttempt++;
            const currentUrl = page.url();

            // Success check
            if (currentUrl.includes('psgninput') || (currentUrl !== urlBefore && !currentUrl.includes('train-list') && !currentUrl.includes('train-search') && !currentUrl.includes('/nget/error'))) {
                navigated = true;
                break;
            }

            if (boardingEnqTokenDead) {
                throw new Error('IRCTC invalidated OAuth access token (HTTP 401) during Book Now — please re-login and avoid concurrent sessions.');
            }

            // Session error check
            if (currentUrl.includes('/nget/error') || (await isSessionErrorPage(page))) {
                const errMsg = 'IRCTC session error screen appeared right after Book Now';
                logger.error('BOOK-NOW', `❌ ${errMsg}`);
                throw new Error(errMsg);
            }

            // 1. Instant check for confirmation popups (Station mismatch, dynamic fare, senior citizen, "Yes", "OK")
            const dismissed = await dismissConfirmPopups(page);
            if (dismissed) {
                logger.step('BOOK-NOW', `✓ Confirmation popup auto-dismissed: "${dismissed}"`);
                await sleep(isTurbo ? 200 : 400);
            }

            // 2. Also check standard handler for WL prompt preference
            const prompt = await handleConfirmPrompt(page, bookingChoice);
            if (prompt.action === 'declined_wl') {
                const errMsg = `IRCTC confirmation prompt: Ticket is on Waiting List ("${prompt.text}"), but preference is "Only Available (Stop if WL)". Halting booking.`;
                logger.error('BOOK-NOW', `🚫 ${errMsg}`);
                availabilityStore.set({
                    status: 'WAITLIST',
                    text: prompt.text,
                    train: target,
                    classCode: config.journey.classCode,
                    date: config.journey.date,
                    timestamp: Date.now(),
                    choice: bookingChoice,
                    proceeded: false,
                    reason: errMsg,
                });
                throw new Error(errMsg);
            } else if (prompt.action === 'accepted') {
                accepted = prompt.text;
                logger.step('BOOK-NOW', `Confirmed IRCTC prompt: "${prompt.text}"`);
            }

            // 3. Dismiss any toast error popups ("Unable to process", "High load")
            await dismissErrorToasts(page);

            // 4. Handle popups (new tabs opened by IRCTC)
            if (popup) {
                const popupPage = popup as Page;
                await popupPage.waitForLoadState('domcontentloaded', { timeout: 800 }).catch(() => {});
                const popupUrl = popupPage.url();
                logger.warn('BOOK-NOW', `IRCTC opened a new tab: ${popupUrl || '(about:blank)'}`);

                if (/booking|psgn|passenger/i.test(popupUrl)) {
                    await popupPage.close().catch(() => {});
                    await page.goto(popupUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
                    if (page.url().includes('psgninput')) {
                        navigated = true;
                        break;
                    }
                }
                popup = null;
            }

            // 4b. In-flight guard: NEVER double-click Book Now while an earlier boardingStationEnq is still waiting on IRCTC
            if (boardingEnqInFlight) {
                logger.info('BOOK-NOW', '⏳ Previous boardingStationEnq is still in-flight — waiting up to 12s before re-clicking Book Now…');
                const inflightWaitEnd = Date.now() + 12000;
                while (boardingEnqInFlight && Date.now() < inflightWaitEnd && !boardingEnqTokenDead) {
                    const u = page.url();
                    if (u.includes('psgninput')) {
                        navigated = true;
                        break;
                    }
                    if (u.includes('/nget/error')) break;
                    const pDismissed = await dismissConfirmPopups(page);
                    if (pDismissed) {
                        logger.step('BOOK-NOW', `✓ Confirmation popup auto-dismissed while awaiting boardingStationEnq: "${pDismissed}"`);
                    }
                    await sleep(100);
                }
                if (navigated) break;
                if (boardingEnqTokenDead) {
                    throw new Error('IRCTC invalidated OAuth access token (HTTP 401) during Book Now — please re-login and avoid concurrent sessions.');
                }
                if (boardingEnqInFlight) {
                    logger.warn('BOOK-NOW', '⚠️ Previous boardingStationEnq exceeded 12s without server response — proceeding carefully with retry…');
                }
            }

            // 5. Trigger SINGLE Book Now click
            logger.step('BOOK-NOW', `▶ Clicking Book Now (attempt ${loopAttempt})…`);
            await clickBookNowFor(row, true).catch(() => {});

            // 6. Give IRCTC sufficient time to process boardingStationEnq and navigate.
            // Extend dynamically up to 15s total while boardingStationEnq is actively in-flight
            // so peak-hour 11 AM latency never triggers a duplicate Book Now click.
            const postClickBaseWait = isTurbo ? 1800 : 2500;
            const clickStartedAt = Date.now();
            const baseDeadline = clickStartedAt + postClickBaseWait;
            const maxInflightDeadline = clickStartedAt + 15000;

            while (Date.now() < baseDeadline || (boardingEnqInFlight && Date.now() < maxInflightDeadline)) {
                await sleep(100);
                const u = page.url();
                if (u.includes('psgninput')) {
                    navigated = true;
                    break;
                }
                if (boardingEnqTokenDead) {
                    throw new Error('IRCTC invalidated OAuth access token (HTTP 401) during Book Now — please re-login and avoid concurrent sessions.');
                }
                if (u.includes('/nget/error') || (await isSessionErrorPage(page))) {
                    const errMsg = 'IRCTC session error screen appeared right after Book Now';
                    logger.error('BOOK-NOW', `❌ ${errMsg}`);
                    throw new Error(errMsg);
                }
                const promptDismissed = await dismissConfirmPopups(page);
                if (promptDismissed) {
                    logger.step('BOOK-NOW', `✓ Confirmation popup auto-dismissed during wait: "${promptDismissed}"`);
                }
            }

            if (navigated) break;

            // Check for error text in page body
            const bodyState = await page.evaluate(() => {
                const b = (document.body.innerText || '').toLowerCase();
                return {
                    highLoad: b.includes('high load') || b.includes('please retry') || b.includes('50074'),
                    notStarted: b.includes('not yet started') || b.includes('booking not allowed'),
                    sessionError: b.includes('session expired') || b.includes('please login again') || b.includes('sorry!!! please try again'),
                };
            }).catch(() => ({ highLoad: false, notStarted: false, sessionError: false }));

            if (bodyState.sessionError) {
                const errMsg = 'IRCTC session error screen appeared right after Book Now';
                logger.error('BOOK-NOW', `❌ ${errMsg}`);
                throw new Error(errMsg);
            }

            if (bodyState.notStarted) {
                logger.warn('BOOK-NOW', `⚠️ Booking not yet started / allowed — waiting 2.5s (attempt ${loopAttempt})…`);
                await sleep(2500);
            } else if (bodyState.highLoad) {
                logger.warn('BOOK-NOW', `⚠️ IRCTC High Load (HTTP 511) detected — clicking class Refresh (attempt ${loopAttempt})…`);
                await dismissErrorToasts(page);
                // Click Refresh button on selected class card
                const refreshed = await row.evaluate(el => {
                    const refreshBtn = el.querySelector('.pre-avl.selected-class .fa-repeat, .pre-avl.selected-class .link, .pre-avl.selected-class') as HTMLElement | null;
                    if (refreshBtn) {
                        refreshBtn.click();
                        return true;
                    }
                    return false;
                }).catch(() => false);
                if (!refreshed && config.journey.classCode) {
                    await selectClassTab(row, config.journey.classCode, true).catch(() => '');
                }
                if (dm) await selectDateCell(row, dm.day, dm.month).catch(() => '');
                await sleep(1500);
            } else {
                // If Book Now is disabled, try to click Refresh or date cell
                const isDisabled = await row.evaluate(el => {
                    const b = el.querySelector('button.train_Search, button.disable-book');
                    return b ? b.classList.contains('disable-book') : false;
                }).catch(() => false);

                if (isDisabled) {
                    await dismissErrorToasts(page);
                    const refreshed = await row.evaluate(el => {
                        const refreshBtn = el.querySelector('.pre-avl.selected-class .fa-repeat, .pre-avl.selected-class .link, .pre-avl.selected-class') as HTMLElement | null;
                        if (refreshBtn) {
                            refreshBtn.click();
                            return true;
                        }
                        return false;
                    }).catch(() => false);
                    if (!refreshed && config.journey.classCode) {
                        await selectClassTab(row, config.journey.classCode, true).catch(() => '');
                    }
                    if (dm) await selectDateCell(row, dm.day, dm.month).catch(() => '');
                    await sleep(800);
                }
            }
        }
    } finally {
        ctx.off('page', onPage);
        page.off('dialog', onDialog);
        page.off('request', onRequest);
        page.off('response', onResponse);
        page.off('requestfailed', onRequestFailed);
    }

    if (navigated) {
        logger.step('BOOK-NOW', `Navigated to ${page.url()}`);
        return;
    }

    if (await isSessionErrorPage(page)) {
        const errMsg = 'IRCTC session error screen appeared right after Book Now';
        logger.error('BOOK-NOW', `❌ ${errMsg}`);
        throw new Error(errMsg);
    }

    // Still on the train list — report exactly what is on screen and THROW error
    await dumpCard(row, 'did not navigate after Book Now');
    const disabled = await row
        .evaluate(el =>
            [...el.querySelectorAll('button')].some(
                b => /disable-book/.test(b.className) && /book now/i.test(b.textContent || '')
            )
        )
        .catch(() => false);
    if (disabled) {
        logger.error(
            'BOOK-NOW',
            'The "Book Now" button is disabled (class "disable-book") — IRCTC is not offering booking ' +
            'for this train/class/date (usually a lost session or the quota is closed).'
        );
    }

    const rawPrompts = await visiblePromptTexts(page);
    const prompts = rawPrompts.filter(p => !/high\s*load\s*[-–]\s*please\s*retry|50074|please\s*select\s*class/i.test(p));
    const confirmed = accepted || nativeAccepted;
    let errMsg = `Step 3 (Book Now) failed: Page did not navigate to passenger details within 90s (still at ${page.url()})`;
    if (prompts.length) {
        errMsg = `Step 3 (Book Now) failed: IRCTC prompt appeared: "${prompts.join(' | ')}"`;
    } else if (confirmed) {
        errMsg = `Step 3 (Book Now) failed: Prompt was confirmed ("${confirmed}") but passenger page still did not open`;
    } else if (disabled) {
        errMsg = `Step 3 (Book Now) failed: Book Now button has "disable-book" (date cell not highlighted or quota closed)`;
    }
    logger.error('BOOK-NOW', `❌ ${errMsg}`);
    throw new Error(errMsg);
}

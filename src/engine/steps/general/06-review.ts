// ══════════════════════════════════════════════════════════════
//  STEP 6 — REVIEW JOURNEY → CONTINUE TO PAYMENT
//  The review page (booking/reviewBooking) renders its own Continue button —
//  a DIFFERENT button from the one on the passenger page (Step 5).
//  This step verifies seat availability (detecting REGRET/NOT AVAILABLE early),
//  auto-solves any review captcha in Tatkal mode, auto-accepts confirmation
//  modals (e.g. Retry Booking Confirmation, WL prompt), clicks Continue via
//  trusted CDP, and transitions to the payment page.
// ══════════════════════════════════════════════════════════════

import { Locator, Page } from 'playwright';
import * as fs from 'fs';
import * as path from 'path';
import { AppConfig } from '../../../config/config-schema';
import { logger } from '../../../utils/logger';
import { CSS } from '../../selectors';
import { dismissModals } from '../../anti-detect';
import { isSessionErrorPage, reopenSearchPage } from '../../session-guard';
import { stepCaptcha } from './07-captcha';

/** IRCTC's payment gateway redirect can be slow; allow a full minute. */
const NAV_TIMEOUT_MS = 60000;

/** True on the Review Journey page. */
function onReviewPage(page: Page): boolean {
    return /\/booking\/reviewBooking/i.test(page.url());
}

/** True when advanced to payment selection or bank redirect. */
function onPaymentPage(page: Page): boolean {
    return /bkgPaymentOptions|bkgpaymentoptions|pg\.irctcpayments|paymentredirect|PaymentRedirect/i.test(page.url());
}

/** Accept IRCTC confirmation modals (Retry Booking Confirmation, WL notice, class confirm, etc.) */
async function acceptConfirmPrompt(page: Page): Promise<string> {
    const evalPromise = page.evaluate(() => {
        const visible = (el: Element) => {
            const h = el as HTMLElement;
            return h.offsetWidth > 0 || h.offsetHeight > 0 || h.getClientRects().length > 0;
        };
        const dialogs = [...document.querySelectorAll('p-dialog, [role="dialog"], .ui-dialog, .modal, p-confirmdialog, .ui-confirmdialog')].filter(visible);

        const label = (b: HTMLElement) =>
            ((b.textContent || (b as HTMLInputElement).value || '') as string).trim();

        for (const d of dialogs) {
            const text = ((d as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim();
            // Never dismiss login, captcha, or OTP dialogs
            if (!text || /user\s*id|password|captcha|otp/i.test(text)) continue;

            const buttons = [...d.querySelectorAll('button, a, input[type="button"], input[type="submit"]')] as HTMLElement[];
            if (!buttons.length) continue;

            // 1. Look for explicit PrimeNG confirm/accept button
            let btn = buttons.find(b =>
                b.classList.contains('ui-confirmdialog-acceptbutton') ||
                b.classList.contains('p-confirm-dialog-accept') ||
                b.querySelector('.pi-check, .fa-check') !== null
            );

            // 2. Look for standard affirmative labels
            if (!btn) {
                btn = buttons.find(b => /^(ok|okay|yes|continue|proceed|confirm|accept|i\s*agree|book\s*now|retry)$/i.test(label(b)));
            }

            // 3. Fallback: look for primary button if no explicit match
            if (!btn) {
                btn = buttons.find(b => b.classList.contains('btn-primary') || b.classList.contains('ui-button-success'));
            }

            if (!btn) continue;

            btn.click();
            return text.slice(0, 200);
        }
        return '';
    }).catch(() => '');

    // Capped to 500ms max so in-flight SPA navigations can never freeze the CDP socket for 30s
    return Promise.race([
        evalPromise,
        new Promise<string>(resolve => setTimeout(() => resolve(''), 500))
    ]);
}

/** The visible desktop Continue button (there is also a hidden mobile one). */
async function visibleContinue(page: Page): Promise<Locator | null> {
    // 1. Desktop specific containers on reviewBooking
    const desktopSelectors = [
        '#review button.train_Search',
        'div.status button.train_Search',
        'button.btnDefault.train_Search',
        'xpath=//*[@id="review"]//button[contains(@class, "train_Search") and contains(text(), "Continue")]',
        'xpath=//button[contains(@class, "train_Search") and contains(text(), "Continue")]',
    ];

    for (const sel of desktopSelectors) {
        const loc = page.locator(sel);
        if (await loc.count().catch(() => 0)) {
            if (await loc.first().isVisible().catch(() => false)) {
                return loc.first();
            }
        }
    }

    // 2. Visible candidates fallback
    const candidates = page.locator('button.train_Search, button.mob-bot-btn, button.btnDefault');
    const count = await candidates.count().catch(() => 0);

    for (let i = 0; i < count; i++) {
        const button = candidates.nth(i);
        if (!(await button.isVisible().catch(() => false))) continue;
        const text = (await button.innerText().catch(() => '')).trim();
        if (/^(continue|next|proceed)$/i.test(text)) return button;
    }

    const fallback = page
        .locator('button')
        .filter({ hasText: /^\s*(continue|next|proceed)\s*$/i })
        .first();
    return (await fallback.count()) && (await fallback.isVisible().catch(() => false))
        ? fallback
        : null;
}

export async function stepReview(page: Page, config: AppConfig): Promise<void> {
    logger.step('REVIEW', 'Continuing from Review Journey to payment…');

    // 1. If Step 5 already pushed past reviewBooking directly to payment, treat as no-op.
    const currentUrl = page.url();
    if (!onReviewPage(page)) {
        if (onPaymentPage(page)) {
            logger.step('REVIEW', `✅ Already past review — on payment page (${currentUrl.slice(0, 80)}) → skipping Step 6`);
            return;
        }
        const msg = `Not on the review page (${currentUrl}) — run Step 5 first`;
        logger.error('REVIEW', `❌ ${msg}`);
        throw new Error(msg);
    }

    // 2. Dismiss late dialogs and fare summary sidebar if blocking view
    await dismissModals(page, 100);
    await page.evaluate(() => {
        const sidebarOk = document.querySelector('p-sidebar button.search_btn, app-fare-summary ~ div button.search_btn') as HTMLElement | null;
        if (sidebarOk && (sidebarOk.textContent || '').trim().toUpperCase() === 'OK') {
            sidebarOk.click();
        }
    }).catch(() => {});

    // 3. Early Seat Availability check (Detect REGRET / NOT AVAILABLE)
    const regretInfo = await page.evaluate(() => {
        const regretEl = document.querySelector('.REGRET, [class*="REGRET"]');
        if (regretEl) {
            const txt = (regretEl.textContent || '').trim();
            return { isRegret: true, text: txt || 'NOT AVAILABLE' };
        }
        const bodyText = document.body.innerText || '';
        if (/\bREGRET\b|NOT AVAILABLE/i.test(bodyText)) {
            const m = bodyText.match(/(?:REGRET|NOT AVAILABLE)[^\n]*/i);
            return { isRegret: true, text: m ? m[0] : 'REGRET' };
        }
        return { isRegret: false, text: '' };
    }).catch(() => ({ isRegret: false, text: '' }));

    if (regretInfo.isRegret) {
        logger.warn('REVIEW', `⚠️ IRCTC seat status is "${regretInfo.text}" (REGRET / NOT AVAILABLE) — booking is closed for this class/quota!`);
    }

    // 4. In Tatkal, if a review captcha is rendered and has not been filled,
    // auto-solve Step 7 first so clicking Continue does not stall!
    const captchaInput = page.locator(CSS.CAPTCHA_INPUT).first();
    if (await captchaInput.isVisible().catch(() => false)) {
        const val = await captchaInput.inputValue().catch(() => '');
        if (!val.trim()) {
            logger.step('REVIEW', '🧩 Review captcha is visible and empty — auto-solving Step 7 before clicking Continue…');
            await stepCaptcha(page, config);
        }
    }

    // 5. Accept any pre-existing confirmation dialogs (WL notice, etc.)
    const initialPrompt = await acceptConfirmPrompt(page);
    if (initialPrompt) {
        logger.step('REVIEW', `✅ Accepted prompt: "${initialPrompt}"`);
        await page.waitForTimeout(300);
    }

    // 6. Find visible Continue button
    const before = page.url();
    const button = await visibleContinue(page);
    if (!button) {
        logger.error('REVIEW', '❌ No visible Continue button found on the review page');
        throw new Error('Continue button not found on the review page');
    }

    page.on('dialog', dialog => {
        logger.info('REVIEW', `Accepting browser dialog: ${dialog.message().slice(0, 200)}`);
        dialog.accept().catch(() => {});
    });

    // 6. Active Submission Loop:
    // IRCTC's Continue button on reviewBooking can have clicks swallowed by the 105px sticky header
    // or active input blur. We active-retry the center-scroll + DOM + CDP click every 2s until
    // /addonServices dispatches or navigation advances!
    let addonServicesDispatched = false;
    let addonServicesSuccess = false;

    const onRequest = (req: any) => {
        try {
            const u = req.url();
            if (u.includes('/addonServices') || u.includes('/bookingInitPayment')) {
                addonServicesDispatched = true;
            }
        } catch {}
    };

    const onResponse = (res: any) => {
        try {
            if (res.url().includes('/addonServices') && res.status() === 200) {
                addonServicesSuccess = true;
            }
        } catch {}
    };

    page.on('request', onRequest);
    page.on('response', onResponse);

    try {
        const timeoutMs = regretInfo.isRegret ? 12000 : NAV_TIMEOUT_MS;
        const deadline = Date.now() + timeoutMs;
        let attempt = 0;
        let lastClickTime = 0;
        let lastProgress = Date.now();

        while (Date.now() < deadline) {
            // Instant 0ms memory check on Playwright URL (avoids blocking CDP runtime during SPA page destroy)
            const curUrl = page.url();
            if (!/\/booking\/reviewBooking/i.test(curUrl) || /bkgPaymentOptions|payment|pg\.irctcpayments/i.test(curUrl)) break;
            if (/\/nget\/error/i.test(curUrl) || (await isSessionErrorPage(page))) break;

            // If addonServices request is already dispatched/in-flight, wait for navigation without injecting DOM scripts
            if (addonServicesDispatched || addonServicesSuccess) {
                await page.waitForTimeout(50);
                continue;
            }

            // Auto-accept confirmation dialogs that appear (e.g. Retry Booking Confirmation)
            const promptText = await acceptConfirmPrompt(page);
            if (promptText) {
                logger.step('REVIEW', `✅ Accepted confirmation prompt: "${promptText}"`);
            }

            // Re-click cadence: Re-click every 1800ms until addonServices fires or page changes!
            if (Date.now() - lastClickTime >= 1800) {
                attempt++;
                lastClickTime = Date.now();

                logger.step('REVIEW', `▶ Clicking Continue on review page (attempt ${attempt})…`);

                // 1. Playwright trusted CDP click on center-aligned button (primary, natural Angular trigger)
                const btn = await visibleContinue(page);
                let clicked = false;
                if (btn) {
                    await btn.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' })).catch(() => {});
                    try {
                        await btn.click({ timeout: 1200 });
                        clicked = true;
                    } catch {
                        try {
                            await btn.click({ timeout: 1200, force: true });
                            clicked = true;
                        } catch {}
                    }
                }

                // 2. Fallback direct DOM click only if CDP click failed
                if (!clicked) {
                    await page.evaluate(() => {
                        (document.activeElement as HTMLElement)?.blur();
                        const b = document.querySelector('#review button.train_Search, div.status button.train_Search, button.btnDefault.train_Search') as HTMLButtonElement | null;
                        if (b) {
                            b.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
                            b.focus();
                            b.click();
                        }
                    }).catch(() => {});
                }
            }

            if (Date.now() - lastProgress >= 10000) {
                lastProgress = Date.now();
                const remaining = Math.round((deadline - Date.now()) / 1000);
                logger.info('REVIEW', `⏳ Waiting for payment page… ${remaining}s left (at ${page.url()})`);
            }

            await page.waitForTimeout(50);
        }
    } finally {
        page.off('request', onRequest);
        page.off('response', onResponse);
    }

    const after = page.url();

    if (/\/nget\/error/i.test(after) || (await isSessionErrorPage(page))) {
        logger.error('REVIEW', '❌ IRCTC invalidated the session ("Sorry!!! Please Try again")');
        await reopenSearchPage(page);
        throw new Error('IRCTC session error after review Continue — re-run steps 0-5.');
    }

    if (onReviewPage(page)) {
        const html = await page.content().catch(() => '');
        if (html) {
            const out = path.join(process.cwd(), 'review-card.html');
            fs.writeFileSync(out, html);
            logger.error('REVIEW', `Continue did not advance — snapshot saved to ${out}`);
        }

        if (regretInfo.isRegret) {
            throw new Error(`IRCTC booking stopped: Seat availability is REGRET (${regretInfo.text}). No seats or waitlist available for booking.`);
        }
        throw new Error('Continue did not open the payment page');
    }

    await page.waitForLoadState('domcontentloaded', { timeout: 300 }).catch(() => {});
    logger.step('REVIEW', `✅ Advanced to ${page.url()}`);
}
